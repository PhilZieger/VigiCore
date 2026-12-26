import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { db } from '../db/index.js';
import { pruneBoxFiles } from './boxes.js';
import { enforceStorageLimit } from './storage.js';
import { rtspWithCredentials } from './onvif.js';
import { openLog } from './logs.js';
import { setRecordTarget } from './streams.js';
import { isGateOpen, setGateListener } from './detection-gate.js';
import { syncMotion, syncMotionLog, stopMotion, tickMotion, type MotionTarget } from './motion.js';

// Segments courts : chaque minute enregistrée est lisible presque tout de suite
const SEGMENT_SECONDS = 60;
// Court délai pour fermer la porte de détection rapidement (la synchronisation est idempotente)
const SYNC_INTERVAL_MS = 5_000;
const INDEX_INTERVAL_MS = 15_000;
const TICK_MOTION_INTERVAL_MS = 1_000;
const RETENTION_INTERVAL_MS = 60 * 60_000;
// Segment sans image : quelques Ko d'en-tête seulement (une seconde de vidéo fait plusieurs centaines de Ko)
const MIN_SEGMENT_BYTES = 20_000;
const EMPTY_SEGMENT_GRACE_MS = 10_000;
const STOP_TIMEOUT_MS = 5_000;

// Nom produit par ffmpeg : AAAAMMJJ-HHMMSS.mp4 (heure locale du serveur)
const SEGMENT_NAME = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.mp4$/;

interface RecordableRow {
  id: number;
  rtsp_url: string | null;
  live_rtsp_url: string | null;
  record_rtsp_url: string | null;
  record_mode: 'continuous' | 'detection';
  record_source: 'ai' | 'motion';
  motion_sensitivity: number;
  username: string;
  password: string;
}

const recorders = new Map<number, ChildProcess>();
// Caméras dont l'enregistrement passe par le flux partagé (streams.ts)
const sharedRecording = new Set<number>();
const timers: NodeJS.Timeout[] = [];

export const recordingsDirFor = (cameraId: number) =>
  path.join(config.dataDir, 'recordings', String(cameraId));

// MP4 fragmenté : chaque segment reste lisible même si ffmpeg est interrompu brutalement
const segmentOutput = (dir: string) => [
  '-map', '0:v:0',
  '-c:v', 'copy',
  // Audio en AAC (les caméras envoient souvent G.711, que MP4 ne sait pas stocker) ; absent = ignoré
  '-map', '0:a:0?',
  '-c:a', 'aac',
  '-b:a', '64k',
  '-ac', '1',
  '-f', 'segment',
  '-segment_time', String(SEGMENT_SECONDS),
  '-reset_timestamps', '1',
  '-strftime', '1',
  '-segment_format', 'mp4',
  '-segment_format_options', 'movflags=+frag_keyframe+empty_moov+default_base_moof',
  path.join(dir, '%Y%m%d-%H%M%S.mp4'),
];

// Flux d'enregistrement différent du direct : un ffmpeg dédié à l'enregistrement uniquement.
// Flux identique : l'enregistrement est ajouté au flux partagé (voir streams.ts).
function startRecorder(cameraId: number, rtspUrl: string) {
  const dir = recordingsDirFor(cameraId);
  fs.mkdirSync(dir, { recursive: true });
  const logFd = openLog(`recorder-${cameraId}.log`);

  const proc = spawn(
    config.ffmpegPath,
    [
      '-hide_banner',
      '-loglevel', 'error',
      '-fflags', '+genpts+nobuffer',
      '-probesize', '500000',
      '-analyzeduration', '1000000',
      '-rtsp_transport', 'tcp',
      '-i', rtspUrl,
      ...segmentOutput(dir),
    ],
    { stdio: ['pipe', 'ignore', logFd], windowsHide: true },
  );
  proc.stdin?.on('error', () => {});

  proc.on('exit', (code) => {
    fs.closeSync(logFd);
    if (code !== 0 && recorders.get(cameraId) === proc) {
      console.warn(`[recorder] caméra ${cameraId} arrêtée (code ${code}), relance au prochain passage`);
    }
    if (recorders.get(cameraId) === proc) recorders.delete(cameraId);
  });
  recorders.set(cameraId, proc);
}

// Arrêt propre : 'q' sur stdin fait finir ffmpeg proprement, kill en dernier recours
function stopRecorder(cameraId: number): Promise<void> {
  const proc = recorders.get(cameraId);
  if (!proc) return Promise.resolve();
  recorders.delete(cameraId);

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      proc.kill();
      resolve();
    }, STOP_TIMEOUT_MS);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    proc.stdin?.write('q');
  });
}

// Synchronise les enregistrements avec les caméras activées
export function syncRecorders() {
  const rows = db
    .prepare(
      `SELECT id, rtsp_url, live_rtsp_url, record_rtsp_url, record_mode, record_source, motion_sensitivity, username, password FROM cameras
       WHERE enabled = 1 AND record_enabled = 1 AND COALESCE(record_rtsp_url, live_rtsp_url, rtsp_url) IS NOT NULL`,
    )
    .all() as RecordableRow[];

  // Mode détection par mouvement : gérée par motion.ts (tampon permanent, sans IA ni porte)
  const motionWanted = new Map<number, MotionTarget>();
  // Mode continu : analyse logicielle seule (journal des mouvements affiché sur la frise)
  const motionLogWanted = new Map<number, MotionTarget>();
  const aiRows: RecordableRow[] = [];
  for (const row of rows) {
    const liveUrl = row.live_rtsp_url ?? row.rtsp_url;
    if (row.record_mode === 'detection' && row.record_source === 'motion') {
      if (liveUrl) {
        motionWanted.set(row.id, {
          url: rtspWithCredentials(liveUrl, row.username, row.password),
          threshold: row.motion_sensitivity,
        });
      }
    } else {
      if (liveUrl && row.record_mode === 'continuous') {
        motionLogWanted.set(row.id, {
          url: rtspWithCredentials(liveUrl, row.username, row.password),
          threshold: row.motion_sensitivity,
        });
      }
      aiRows.push(row);
    }
  }
  // Avant le reste : libère aussi les caméras qui viennent de changer de mode
  syncMotion(motionWanted, recordingsDirFor);
  syncMotionLog(motionLogWanted);

  const wantedSeparate = new Set<number>();
  const wantedShared = new Set<number>();
  for (const row of aiRows) {
    // Mode détection : pas d'enregistrement tant que la porte est fermée (aucune détection récente)
    if (row.record_mode === 'detection' && !isGateOpen(row.id)) continue;
    const liveUrl = row.live_rtsp_url ?? row.rtsp_url!;
    const recordUrl = row.record_rtsp_url ?? liveUrl;
    if (recordUrl === liveUrl) {
      wantedShared.add(row.id);
      if (recorders.has(row.id)) void stopRecorder(row.id);
      setRecordTarget(
        row.id,
        rtspWithCredentials(liveUrl, row.username, row.password),
        segmentOutput(recordingsDirFor(row.id)),
      );
      fs.mkdirSync(recordingsDirFor(row.id), { recursive: true });
    } else {
      wantedSeparate.add(row.id);
      setRecordTarget(row.id, null);
      if (!recorders.has(row.id)) {
        startRecorder(row.id, rtspWithCredentials(recordUrl, row.username, row.password));
      }
    }
  }

  for (const id of [...recorders.keys()]) {
    if (!wantedSeparate.has(id)) void stopRecorder(id);
  }
  for (const id of [...sharedRecording]) {
    if (!wantedShared.has(id)) setRecordTarget(id, null);
  }
  sharedRecording.clear();
  for (const id of wantedShared) sharedRecording.add(id);
}

export function stopRecorderFor(cameraId: number) {
  sharedRecording.delete(cameraId);
  setRecordTarget(cameraId, null);
  return stopRecorder(cameraId);
}


const upsertSegment = db.prepare(
  `INSERT INTO recordings (camera_id, file, started_at, ended_at, size_bytes)
   VALUES (?, ?, ?, ?, ?)
   ON CONFLICT (camera_id, file) DO UPDATE SET
     ended_at = excluded.ended_at, size_bytes = excluded.size_bytes`,
);

// Indexe les fichiers présents sur disque. Le segment en cours d'écriture est mis à jour à chaque passage.
export function indexRecordings() {
  const cameras = db.prepare('SELECT id FROM cameras').all() as { id: number }[];
  for (const { id } of cameras) {
    const dir = recordingsDirFor(id);
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      const m = SEGMENT_NAME.exec(file);
      if (!m) continue;
      const startedAt = new Date(
        Number(m[1]), Number(m[2]) - 1, Number(m[3]),
        Number(m[4]), Number(m[5]), Number(m[6]),
      );
      const fullPath = path.join(dir, file);
      const stat = fs.statSync(fullPath);
      // Segment fermé sans image : redémarrage du flux avant la prochaine image clé (ffmpeg n'écrit que l'en-tête)
      const closed = Date.now() - stat.mtimeMs > EMPTY_SEGMENT_GRACE_MS;
      if (closed && stat.size < MIN_SEGMENT_BYTES) {
        try {
          fs.rmSync(fullPath, { force: true });
          db.prepare('DELETE FROM recordings WHERE camera_id = ? AND file = ?').run(id, file);
        } catch {
          // Fichier encore verrouillé : nouvelle tentative au passage suivant
        }
        continue;
      }
      upsertSegment.run(
        id,
        file,
        startedAt.toISOString(),
        stat.mtime.toISOString(),
        stat.size,
      );
    }
  }
}

// Supprime les enregistrements plus anciens que la rétention de chaque caméra
export function pruneRecordings() {
  const cameras = db.prepare('SELECT id, retention_days FROM cameras').all() as {
    id: number;
    retention_days: number;
  }[];
  const remove = db.prepare('DELETE FROM recordings WHERE id = ?');
  let maxRetentionDays = 0;
  for (const cam of cameras) {
    maxRetentionDays = Math.max(maxRetentionDays, cam.retention_days);
    const cutoff = new Date(Date.now() - cam.retention_days * 86_400_000).toISOString();
    const old = db
      .prepare('SELECT id, file FROM recordings WHERE camera_id = ? AND started_at < ?')
      .all(cam.id, cutoff) as { id: number; file: string }[];
    for (const row of old) {
      fs.rmSync(path.join(recordingsDirFor(cam.id), row.file), { force: true });
      remove.run(row.id);
    }
    pruneBoxFiles(cam.id, Date.parse(cutoff));
  }
  db.prepare('DELETE FROM motion_events WHERE started_at < ?').run(
    new Date(Date.now() - maxRetentionDays * 86_400_000).toISOString(),
  );
}

// Index puis rotation : la limite d'espace s'applique sur des tailles à jour
function indexAndRotate() {
  indexRecordings();
  enforceStorageLimit();
}

export function startRecorderService() {
  setGateListener(() => syncRecorders());
  syncRecorders();
  pruneRecordings();
  indexAndRotate();
  timers.push(
    setInterval(syncRecorders, SYNC_INTERVAL_MS),
    setInterval(indexAndRotate, INDEX_INTERVAL_MS),
    setInterval(pruneRecordings, RETENTION_INTERVAL_MS),
    setInterval(tickMotion, TICK_MOTION_INTERVAL_MS),
  );
  for (const t of timers) t.unref();
}

export async function stopRecorderService() {
  for (const t of timers.splice(0)) clearInterval(t);
  await Promise.all([...recorders.keys()].map(stopRecorder));
  await stopMotion();
}
