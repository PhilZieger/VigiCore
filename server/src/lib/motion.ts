import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { db } from '../db/index.js';
import { openLog } from './logs.js';
import { setMotionTarget, setRecordTarget } from './streams.js';

// Détection de mouvement logicielle (sans IA) avec pré-enregistrement.
// Un tampon glissant de petits segments copiés est conservé en permanence. Au mouvement, on prélève
// le début (PRE_ROLL_MS avant la détection) puis on enregistre jusqu'à POST_ROLL_MS après le dernier mouvement.
const BUFFER_SEGMENT_SECONDS = 5;
const PRE_ROLL_MS = 5_000;
const POST_ROLL_MS = 15_000;
const MAX_EVENT_MS = 5 * 60_000;
const BUFFER_KEEP_MS = 60_000;
// Grille d'analyse fixe 320x180, quelle que soit la taille de l'image reçue
const SAMPLE_W = 320;
const SAMPLE_H = 180;
// Écart de luminosité (0-255) à partir duquel un pixel est considéré comme modifié
const PIXEL_DELTA = 25;
const BUFFER_NAME = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.mp4$/;

export interface MotionTarget {
  url: string;
  threshold: number;
}

interface BufferFile {
  file: string;
  start: number;
}

interface Sampler {
  threshold: number;
  prev: Uint8Array | null;
}

interface CamState extends Sampler {
  url: string;
  recDir: string;
  bufDir: string;
  lastMotion: number;
  event: { startedAt: number; preWall: number; dbId: number } | null;
  busy: Promise<void> | null;
}

// Caméra en enregistrement continu : seulement un journal des mouvements (aucun clip)
interface LogCam extends Sampler {
  lastMotion: number;
  dbId: number | null;
}

const cams = new Map<number, CamState>();
const logCams = new Map<number, LogCam>();

const insertMotionEvent = db.prepare('INSERT INTO motion_events (camera_id, started_at, ended_at) VALUES (?, ?, ?)');
const touchMotionEvent = db.prepare('UPDATE motion_events SET ended_at = ? WHERE id = ?');

export const motionBufferDirFor = (cameraId: number) =>
  path.join(config.dataDir, 'motion-buffer', String(cameraId));

// Segments copiés (sans réencodage) dans le tampon, nommés par heure de début
function bufferArgs(bufDir: string): string[] {
  fs.mkdirSync(bufDir, { recursive: true });
  return [
    '-map', '0:v:0',
    '-c:v', 'copy',
    '-map', '0:a:0?',
    '-c:a', 'aac',
    '-b:a', '64k',
    '-ac', '1',
    '-f', 'segment',
    '-segment_time', String(BUFFER_SEGMENT_SECONDS),
    '-reset_timestamps', '1',
    '-strftime', '1',
    '-segment_format', 'mp4',
    '-segment_format_options', 'movflags=+frag_keyframe+empty_moov+default_base_moof',
    path.join(bufDir, '%Y%m%d-%H%M%S.mp4'),
  ];
}

function listBuffer(dir: string): BufferFile[] {
  if (!fs.existsSync(dir)) return [];
  const files: BufferFile[] = [];
  for (const file of fs.readdirSync(dir)) {
    const m = BUFFER_NAME.exec(file);
    if (!m) continue;
    const start = new Date(
      Number(m[1]), Number(m[2]) - 1, Number(m[3]),
      Number(m[4]), Number(m[5]), Number(m[6]),
    ).getTime();
    files.push({ file, start });
  }
  return files.sort((a, b) => a.start - b.start);
}

// Index du dernier segment commençant avant t (-1 si aucun)
function lastIndexAtOrBefore(files: BufferFile[], t: number): number {
  for (let i = files.length - 1; i >= 0; i--) {
    if (files[i]!.start <= t) return i;
  }
  return -1;
}

// Pourcentage de pixels ayant changé depuis l'image précédente (luminosité approchée)
function changedPercent(st: Sampler, frame: Buffer, width: number): number {
  const height = frame.length / (width * 3);
  const stepX = width / SAMPLE_W;
  const stepY = height / SAMPLE_H;
  const cur = new Uint8Array(SAMPLE_W * SAMPLE_H);
  const prev = st.prev;
  let changed = 0;
  let i = 0;
  for (let sy = 0; sy < SAMPLE_H; sy++) {
    const y = Math.floor(sy * stepY);
    for (let sx = 0; sx < SAMPLE_W; sx++) {
      const s = (y * width + Math.floor(sx * stepX)) * 3;
      const v = (frame[s]! * 77 + frame[s + 1]! * 150 + frame[s + 2]! * 29) >> 8;
      cur[i] = v;
      if (prev && Math.abs(v - prev[i]!) > PIXEL_DELTA) changed++;
      i++;
    }
  }
  st.prev = cur;
  return (changed / cur.length) * 100;
}

// Enregistre ou prolonge un événement de mouvement dans la base (utilisé par la frise)
function recordMotion(cameraId: number, dbId: number | null, now: number): number {
  const iso = new Date(now).toISOString();
  if (dbId === null) return Number(insertMotionEvent.run(cameraId, iso, iso).lastInsertRowid);
  touchMotionEvent.run(iso, dbId);
  return dbId;
}

function onMotionFrame(cameraId: number, frame: Buffer, width: number) {
  const st = cams.get(cameraId);
  if (!st) return;
  const now = Date.now();
  const percent = changedPercent(st, frame, width);
  if (percent < st.threshold) return;
  st.lastMotion = now;
  if (!st.event) {
    const dbId = recordMotion(cameraId, null, now);
    st.event = { startedAt: now, preWall: now - PRE_ROLL_MS, dbId };
    console.log(`[motion] caméra ${cameraId} : mouvement détecté (${percent.toFixed(1)} %)`);
  } else {
    recordMotion(cameraId, st.event.dbId, now);
  }
}

// Journal seul (enregistrement continu) : un événement se termine après POST_ROLL_MS sans mouvement
function onLogFrame(cameraId: number, frame: Buffer, width: number) {
  const st = logCams.get(cameraId);
  if (!st) return;
  const now = Date.now();
  if (changedPercent(st, frame, width) < st.threshold) return;
  st.lastMotion = now;
  st.dbId = recordMotion(cameraId, st.dbId, now);
}

// Concatène les segments du tampon (copie directe) en un seul MP4 dans le dossier des enregistrements
function saveClip(cameraId: number, st: CamState, clip: BufferFile[]): Promise<void> {
  fs.mkdirSync(st.recDir, { recursive: true });
  const name = clip[0]!.file;
  const out = path.join(st.recDir, name);
  const tmp = `${out}.part`;
  const list = path.join(st.bufDir, `concat-${Date.now()}.txt`);
  const lines = clip.map((c) => {
    const p = path.join(st.bufDir, c.file).replace(/\\/g, '/').replace(/'/g, "'\\''");
    return `file '${p}'`;
  });
  fs.writeFileSync(list, lines.join('\n'));

  const logFd = openLog(`motion-${cameraId}.log`);
  return new Promise((resolve) => {
    const proc = spawn(
      config.ffmpegPath,
      [
        '-hide_banner',
        '-loglevel', 'error',
        '-f', 'concat',
        '-safe', '0',
        '-i', list,
        '-c', 'copy',
        '-avoid_negative_ts', 'make_zero',
        '-f', 'mp4',
        tmp,
      ],
      { stdio: ['ignore', 'ignore', logFd], windowsHide: true },
    );
    proc.on('error', () => {
      fs.closeSync(logFd);
      fs.rmSync(list, { force: true });
      fs.rmSync(tmp, { force: true });
      console.warn(`[motion] caméra ${cameraId} : ffmpeg introuvable pour l'enregistrement`);
      resolve();
    });
    proc.on('close', (code) => {
      fs.closeSync(logFd);
      fs.rmSync(list, { force: true });
      if (code === 0 && fs.existsSync(tmp)) {
        fs.renameSync(tmp, out);
        console.log(`[motion] caméra ${cameraId} : enregistrement ${name} sauvegardé`);
      } else {
        fs.rmSync(tmp, { force: true });
        console.warn(`[motion] caméra ${cameraId} : échec de l'enregistrement (code ${code})`);
      }
      resolve();
    });
  });
}

// Termine l'événement en cours : prélève le tampon de preWall jusqu'au segment d'indice last
function closeEvent(cameraId: number, st: CamState, files: BufferFile[], last: number) {
  const event = st.event;
  if (!event) return;
  st.event = null;
  const first = Math.max(0, lastIndexAtOrBefore(files, event.preWall));
  const clip = files.slice(first, last + 1);
  if (clip.length === 0) return;
  st.busy = saveClip(cameraId, st, clip).finally(() => {
    st.busy = null;
  });
}

// Supprime les segments du tampon devenus inutiles (le dernier est en cours d'écriture)
function pruneBuffer(st: CamState, now: number) {
  if (st.busy) return;
  let cutoff = now - BUFFER_KEEP_MS;
  if (st.event) cutoff = Math.min(cutoff, st.event.preWall - 10_000);
  const files = listBuffer(st.bufDir);
  for (const f of files.slice(0, -1)) {
    if (f.start < cutoff) fs.rmSync(path.join(st.bufDir, f.file), { force: true });
  }
}

// Appelé chaque seconde : fin d'événement après POST_ROLL_MS sans mouvement, et nettoyage du tampon
export function tickMotion() {
  const now = Date.now();
  for (const st of logCams.values()) {
    if (st.dbId !== null && now - st.lastMotion > POST_ROLL_MS) st.dbId = null;
  }
  for (const [cameraId, st] of cams) {
    pruneBuffer(st, now);
    if (!st.event || st.busy) continue;

    const files = listBuffer(st.bufDir);
    if (files.length < 2) continue;
    const tooLong = now - st.event.startedAt > MAX_EVENT_MS;
    if (tooLong) {
      // Mouvement continu très long : on coupe l'enregistrement (le segment en cours est exclu)
      closeEvent(cameraId, st, files, files.length - 2);
      continue;
    }
    const end = st.lastMotion + POST_ROLL_MS;
    // Le segment suivant doit commencer après la fin : le segment précédent est alors complet
    if (files[files.length - 1]!.start <= end) continue;
    closeEvent(cameraId, st, files, lastIndexAtOrBefore(files, end));
  }
}

export function syncMotion(wanted: Map<number, MotionTarget>, recordingsDirFor: (id: number) => string) {
  for (const [cameraId, target] of wanted) {
    let st = cams.get(cameraId);
    if (!st) {
      st = {
        url: target.url,
        threshold: target.threshold,
        recDir: recordingsDirFor(cameraId),
        bufDir: motionBufferDirFor(cameraId),
        prev: null,
        lastMotion: 0,
        event: null,
        busy: null,
      };
      cams.set(cameraId, st);
    }
    st.url = target.url;
    st.threshold = target.threshold;
    st.recDir = recordingsDirFor(cameraId);
    setRecordTarget(cameraId, target.url, bufferArgs(st.bufDir));
    setMotionTarget(cameraId, target.url, (frame, width) => onMotionFrame(cameraId, frame, width));
  }

  // Caméras qui ne sont plus en mode mouvement : on termine l'éventuel événement et on libère le flux
  for (const [cameraId, st] of [...cams]) {
    if (wanted.has(cameraId)) continue;
    cams.delete(cameraId);
    setMotionTarget(cameraId, null);
    setRecordTarget(cameraId, null);
    if (st.event) {
      const files = listBuffer(st.bufDir);
      closeEvent(cameraId, st, files, files.length - 2);
    }
    const bufDir = st.bufDir;
    void (st.busy ?? Promise.resolve()).then(() => removeBufferDir(bufDir));
  }
}

// Caméras en enregistrement continu : analyse seule, pour journaliser les mouvements sur la frise
export function syncMotionLog(wanted: Map<number, MotionTarget>) {
  for (const [cameraId, target] of wanted) {
    if (cams.has(cameraId)) continue;
    let st = logCams.get(cameraId);
    if (!st) {
      st = { threshold: target.threshold, prev: null, lastMotion: 0, dbId: null };
      logCams.set(cameraId, st);
    }
    st.threshold = target.threshold;
    setMotionTarget(cameraId, target.url, (frame, width) => onLogFrame(cameraId, frame, width));
  }

  for (const cameraId of [...logCams.keys()]) {
    if (wanted.has(cameraId)) continue;
    logCams.delete(cameraId);
    setMotionTarget(cameraId, null);
  }
}

// Windows garde un verrou sur les segments tant que ffmpeg les écrit : on réessaie, sans jamais faire planter le serveur
function removeBufferDir(dir: string, attempt = 0): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    if (attempt < 10) {
      setTimeout(() => removeBufferDir(dir, attempt + 1), 1000).unref();
    } else {
      console.warn(`[motion] nettoyage impossible de ${dir}:`, (err as Error).message);
    }
  }
}

export async function stopMotion(): Promise<void> {
  const pending: Promise<void>[] = [];
  for (const [cameraId, st] of cams) {
    if (st.event) {
      const files = listBuffer(st.bufDir);
      closeEvent(cameraId, st, files, files.length - 2);
    }
    if (st.busy) pending.push(st.busy);
  }
  cams.clear();
  logCams.clear();
  await Promise.all(pending);
}
