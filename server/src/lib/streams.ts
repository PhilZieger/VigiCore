import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { openLog } from './logs.js';
import { feedInputUrl } from './go2rtc.js';

// Taille des images envoyées à la détection (16:9, letterbox depuis le flux)
export const FRAME_W = 1280;
export const FRAME_H = 720;
// Mouvement seul (sans IA) : image réduite, bien moins de données à transférer et analyser
export const MOTION_FRAME_W = 320;
export const MOTION_FRAME_H = 180;
// Cadence fixe du flux de détection ; le détecteur applique sa propre cadence par caméra
const DETECT_FPS = 4;

// Le flux reste ouvert tant que le direct est regardé (ou enregistrement / détection actifs)
const IDLE_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 5_000;
const STABLE_MS = 30_000;
const MAX_RETRY_MS = 60_000;
const RETRY_BASE_MS = 2_000;

interface Target {
  url: string | null;
  lastAccess: number;
  record: boolean;
  recordArgs: string[];
  detect: boolean;
  onFrame: ((frame: Buffer) => void) | null;
  // Détection de mouvement logicielle : reçoit les mêmes images que la détection IA
  motion: boolean;
  onMotionFrame: ((frame: Buffer, width: number) => void) | null;
}

interface Feed {
  proc: ChildProcess;
  url: string;
  record: boolean;
  detect: boolean;
  motion: boolean;
  startedAt: number;
  stopping: boolean;
  exited: Promise<void>;
}

// Une seule connexion RTSP par caméra, partagée entre direct (HLS), enregistrement et détection
const targets = new Map<number, Target>();
const feeds = new Map<number, Feed>();
const failures = new Map<number, number>();
const retryTimers = new Map<number, NodeJS.Timeout>();
// Caméras dont le démarrage attend la sonde du codec
const starting = new Set<number>();

export const streamDirFor = (cameraId: number) =>
  path.join(config.dataDir, 'streams', String(cameraId));

// Playlist et segments : n'existent que pendant un flux actif (sinon le lecteur rejoue des images périmées)
const STALE_FILE = /^(index\.m3u8|seg\d+\.ts)$/;

function removeStaleFiles(dir: string) {
  if (!fs.existsSync(dir)) return;
  for (const file of fs.readdirSync(dir)) {
    if (STALE_FILE.test(file)) fs.rmSync(path.join(dir, file), { force: true });
  }
}

// Au démarrage du serveur, aucun flux n'est actif : on nettoie les restes de la session précédente
const streamsRoot = path.join(config.dataDir, 'streams');
if (fs.existsSync(streamsRoot)) {
  for (const id of fs.readdirSync(streamsRoot)) removeStaleFiles(path.join(streamsRoot, id));
}

function targetFor(cameraId: number): Target {
  let t = targets.get(cameraId);
  if (!t) {
    t = { url: null, lastAccess: 0, record: false, recordArgs: [], detect: false, onFrame: null, motion: false, onMotionFrame: null };
    targets.set(cameraId, t);
  }
  return t;
}

function isNeeded(t: Target): boolean {
  return Date.now() - t.lastAccess <= IDLE_TIMEOUT_MS || t.record || t.detect || t.motion;
}

const ffprobePath = config.ffmpegPath.replace(/ffmpeg(\.exe)?$/i, (m) => m.replace('ffmpeg', 'ffprobe'));
const codecCache = new Map<string, Promise<string | null>>();

// Cache disque du codec par caméra : évite la sonde RTSP au démarrage du serveur.
// L'empreinte (hash de l'URL) évite de stocker les identifiants et invalide le cache si l'URL change.
const codecCacheFile = path.join(config.dataDir, 'codec-cache.json');
interface CodecEntry {
  fingerprint: string;
  codec: string;
}
const urlFingerprint = (url: string) => crypto.createHash('sha256').update(url).digest('hex');

function readCodecCache(): Record<string, CodecEntry> {
  try {
    return JSON.parse(fs.readFileSync(codecCacheFile, 'utf8')) as Record<string, CodecEntry>;
  } catch {
    return {};
  }
}

function writeCodecCache(cache: Record<string, CodecEntry>) {
  try {
    fs.writeFileSync(codecCacheFile, JSON.stringify(cache, null, 2));
  } catch {
    // Cache non écrit : le codec sera simplement re-sondé au prochain démarrage
  }
}

// Codec vidéo du flux (ex. "h264", "hevc"), mis en cache par URL ; null si la caméra est injoignable
function videoCodec(url: string): Promise<string | null> {
  let pending = codecCache.get(url);
  if (!pending) {
    pending = new Promise<string | null>((resolve) => {
      const proc = spawn(
        ffprobePath,
        ['-v', 'error', '-rtsp_transport', 'tcp', '-select_streams', 'v:0',
          '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', url],
        { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
      );
      let out = '';
      proc.stdout.on('data', (d: Buffer) => (out += d.toString()));
      const timer = setTimeout(() => proc.kill(), 15_000);
      proc.on('error', () => {
        clearTimeout(timer);
        resolve(null);
      });
      proc.on('close', (code) => {
        clearTimeout(timer);
        resolve(code === 0 && out.trim() ? out.trim().toLowerCase() : null);
      });
    }).then((codec) => {
      if (!codec) codecCache.delete(url);
      return codec;
    });
    codecCache.set(url, pending);
  }
  return pending;
}

function startFeed(cameraId: number, t: Target, copyVideo: boolean) {
  const url = t.url!;
  const dir = streamDirFor(cameraId);
  fs.mkdirSync(dir, { recursive: true });
  removeStaleFiles(dir);
  const logFd = openLog(`stream-${cameraId}.log`);
  const withDetect = t.detect || t.motion;
  // Taille de l'image lue sur stdout : 1280x720 si l'IA l'utilise, sinon petite image pour le mouvement seul
  const pipeW = t.detect ? FRAME_W : MOTION_FRAME_W;
  const pipeH = t.detect ? FRAME_H : MOTION_FRAME_H;
  const pipeBytes = pipeW * pipeH * 3;

  // H.264 : copie directe (aucun réencodage, très peu de CPU). Autres codecs (H.265...) : réencodage H.264.
  const videoArgs = copyVideo
    ? ['-c:v', 'copy']
    : [
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-tune', 'zerolatency',
        '-force_key_frames', 'expr:gte(t,n_forced*2)',
        '-sc_threshold', '0',
        '-crf', '26',
        '-pix_fmt', 'yuv420p',
      ];

  const args = [
    '-hide_banner',
    '-loglevel', 'error',
    '-fflags', '+genpts+nobuffer',
    '-probesize', '500000',
    '-analyzeduration', '1000000',
    '-rtsp_transport', 'tcp',
    '-i', feedInputUrl(cameraId, url),
    // Direct : segments HLS de 2 s, coupés aux images clés de la caméra (ou toutes les 2 s si réencodage)
    '-map', '0:v:0',
    ...videoArgs,
    '-map', '0:a:0?',
    '-c:a', 'aac',
    '-b:a', '64k',
    '-ac', '1',
    '-f', 'hls',
    // Segments de 2 s et 6 gardés : plus de marge pour absorber les à-coups du CPU sans gel
    '-hls_time', '2',
    // Plus longue que la playlist servie (6) : le serveur ne référence jamais un segment supprimé par ffmpeg
    '-hls_list_size', '10',
    // program_date_time : chaque segment porte son heure réelle, le navigateur peut ainsi caler les boîtes sur l'image
    '-hls_flags', 'delete_segments+omit_endlist+program_date_time',
    // La playlist est générée par le serveur (ffmpeg ne renomme plus rien, ce qui est bloqué sous Windows)
    '-hls_segment_filename', path.join(dir, 'seg%05d.ts'),
    path.join(dir, 'ffmpeg-internal.m3u8'),
  ];
  // Enregistrement : segments MP4 fournis par l'enregistreur
  if (t.record) args.push(...t.recordArgs);
  // Détection : images RGB brutes lues sur stdout
  if (withDetect) {
    args.push(
      '-map', '0:v:0',
      '-an',
      '-vf',
      `fps=${DETECT_FPS},scale=${pipeW}:${pipeH}:force_original_aspect_ratio=decrease,pad=${pipeW}:${pipeH}:(ow-iw)/2:(oh-ih)/2`,
      '-pix_fmt', 'rgb24',
      '-f', 'rawvideo',
      'pipe:1',
    );
  }

  const proc = spawn(config.ffmpegPath, args, {
    stdio: ['pipe', withDetect ? 'pipe' : 'ignore', logFd],
    windowsHide: true,
  });
  proc.stdin?.on('error', () => {});

  let resolveExit!: () => void;
  const feed: Feed = {
    proc,
    url,
    record: t.record,
    detect: t.detect,
    motion: t.motion,
    startedAt: Date.now(),
    stopping: false,
    exited: new Promise<void>((resolve) => (resolveExit = resolve)),
  };
  feeds.set(cameraId, feed);
  startPlaylist(cameraId);

  if (withDetect) {
    let buffer = Buffer.alloc(0);
    proc.stdout?.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= pipeBytes) {
        const frame = buffer.subarray(0, pipeBytes);
        buffer = buffer.subarray(pipeBytes);
        const t = targets.get(cameraId);
        if (t?.detect) t.onFrame?.(frame);
        t?.onMotionFrame?.(frame, pipeW);
      }
    });
  }

  proc.on('exit', (code) => {
    fs.closeSync(logFd);
    if (feeds.get(cameraId) === feed) feeds.delete(cameraId);
    stopPlaylist(cameraId);
    // Flux arrêté : sa playlist ne doit plus être servie
    removeStaleFiles(dir);
    resolveExit();
    if (feed.stopping) return;

    // Arrêt inattendu (caméra injoignable, coupure) : relance avec attente croissante
    const stable = Date.now() - feed.startedAt > STABLE_MS;
    const count = stable ? 1 : (failures.get(cameraId) ?? 0) + 1;
    failures.set(cameraId, count);
    const delay = Math.min(MAX_RETRY_MS, RETRY_BASE_MS * 2 ** (count - 1));
    console.warn(`[stream] caméra ${cameraId} arrêtée (code ${code}), relance dans ${delay / 1000} s`);
    retryTimers.set(
      cameraId,
      setTimeout(() => {
        retryTimers.delete(cameraId);
        reconcile(cameraId);
      }, delay),
    );
  });
}

// Lance, relance ou arrête le flux selon les besoins actuels de la caméra
function reconcile(cameraId: number) {
  const t = targets.get(cameraId);
  const feed = feeds.get(cameraId);
  if (!t || !t.url || !isNeeded(t)) {
    if (feed) void stopFeed(cameraId);
    return;
  }
  if (feed) {
    if (feed.stopping) return;
    if (feed.url === t.url && feed.record === t.record && feed.detect === t.detect && feed.motion === t.motion) return;
    // Changement d'options : on arrête proprement puis on relance
    void stopFeed(cameraId).then(() => reconcile(cameraId));
    return;
  }
  if (retryTimers.has(cameraId) || starting.has(cameraId)) return;

  // Codec déjà connu pour cette URL : démarrage immédiat, sans session RTSP de sonde
  const fingerprint = urlFingerprint(t.url);
  const cached = readCodecCache()[String(cameraId)];
  if (cached && cached.fingerprint === fingerprint) {
    console.log(`[stream] caméra ${cameraId} : codec ${cached.codec} (cache)`);
    startFeed(cameraId, t, cached.codec === 'h264');
    return;
  }

  starting.add(cameraId);
  void videoCodec(t.url).then((codec) => {
    starting.delete(cameraId);
    // Vérifie l'état actuel : il a pu changer pendant la sonde
    const current = targets.get(cameraId);
    if (!current || !current.url || !isNeeded(current) || feeds.has(cameraId)) return;
    if (codec) {
      const cache = readCodecCache();
      cache[String(cameraId)] = { fingerprint: urlFingerprint(current.url), codec };
      writeCodecCache(cache);
    }
    const copyVideo = codec === 'h264';
    console.log(`[stream] caméra ${cameraId} : codec ${codec ?? 'inconnu'}, ${copyVideo ? 'copie directe' : 'réencodage'}`);
    startFeed(cameraId, current, copyVideo);
  });
}

function stopFeed(cameraId: number): Promise<void> {
  const feed = feeds.get(cameraId);
  if (!feed) return Promise.resolve();
  if (!feed.stopping) {
    feed.stopping = true;
    // 'q' laisse ffmpeg finir proprement le segment MP4 en cours
    const timer = setTimeout(() => feed.proc.kill(), STOP_TIMEOUT_MS);
    void feed.exited.then(() => clearTimeout(timer));
    feed.proc.stdin?.write('q');
  }
  return feed.exited;
}

// Démarre ou arrête le direct HLS (appelé par la route de lecture)
export function ensureStream(cameraId: number, rtspUrl: string): string {
  const t = targetFor(cameraId);
  t.url = rtspUrl;
  t.lastAccess = Date.now();
  reconcile(cameraId);
  return streamDirFor(cameraId);
}

// Enregistrement sur le même flux : recordArgs = sorties MP4 ; null = pas d'enregistrement sur ce flux
export function setRecordTarget(cameraId: number, url: string | null, recordArgs: string[] = []) {
  const t = targetFor(cameraId);
  t.record = url !== null;
  t.recordArgs = recordArgs;
  if (url) t.url = url;
  reconcile(cameraId);
}

// Détection sur le même flux : onFrame reçoit chaque image RGB 640x640 ; null = désactivé
export function setDetectTarget(
  cameraId: number,
  url: string | null,
  onFrame: ((frame: Buffer) => void) | null = null,
) {
  const t = targetFor(cameraId);
  t.detect = url !== null;
  t.onFrame = url !== null ? onFrame : null;
  if (url) t.url = url;
  reconcile(cameraId);
}


// Détection de mouvement sur le même flux : onFrame reçoit chaque image RGB (largeur fournie) ; null = désactivé
export function setMotionTarget(
  cameraId: number,
  url: string | null,
  onFrame: ((frame: Buffer, width: number) => void) | null = null,
) {
  const t = targetFor(cameraId);
  t.motion = url !== null;
  t.onMotionFrame = url !== null ? onFrame : null;
  if (url) t.url = url;
  reconcile(cameraId);
}

export function touchStream(cameraId: number) {
  const t = targets.get(cameraId);
  if (t) t.lastAccess = Date.now();
}

// Playlist HLS générée par le serveur à partir des segments écrits par ffmpeg (évite le renommage bloqué sous Windows)
const playlistTimers = new Map<number, NodeJS.Timeout>();
const LIST_SIZE = 6;

interface PlaylistEntry {
  duration: number;
  date: string | null;
  file: string;
}

// Lit la playlist écrite par ffmpeg (durées et heures réelles de chaque segment)
function readFfmpegPlaylist(dir: string): { mediaSequence: number; entries: PlaylistEntry[] } {
  const text = fs.readFileSync(path.join(dir, 'ffmpeg-internal.m3u8'), 'utf8');
  let mediaSequence = 0;
  const entries: PlaylistEntry[] = [];
  let duration: number | null = null;
  let date: string | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) mediaSequence = Number(line.slice(22));
    else if (line.startsWith('#EXTINF:')) duration = parseFloat(line.slice(8));
    else if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) date = line.slice(25);
    else if (line && !line.startsWith('#') && duration !== null) {
      entries.push({ duration, date, file: line });
      duration = null;
      date = null;
    }
  }
  return { mediaSequence, entries };
}

function writePlaylist(cameraId: number) {
  const dir = streamDirFor(cameraId);
  try {
    const { mediaSequence, entries } = readFfmpegPlaylist(dir);
    // Le dernier segment est en cours d'écriture : il est exclu
    const start = Math.max(0, entries.length - 1 - LIST_SIZE);
    const complete = entries.slice(start, entries.length - 1);
    if (complete.length === 0) return;
    const target = Math.ceil(Math.max(...complete.map((e) => e.duration)));
    const lines = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      `#EXT-X-TARGETDURATION:${target}`,
      `#EXT-X-MEDIA-SEQUENCE:${mediaSequence + start}`,
    ];
    for (const e of complete) {
      if (e.date) lines.push(`#EXT-X-PROGRAM-DATE-TIME:${e.date}`);
      lines.push(`#EXTINF:${e.duration.toFixed(3)},`, e.file);
    }
    const out = path.join(dir, 'index.m3u8');
    const tmp = path.join(dir, `.index-${process.pid}.tmp`);
    fs.writeFileSync(tmp, lines.join('\n') + '\n');
    fs.renameSync(tmp, out);
  } catch {
    // Playlist pas encore prête, ou fichier momentanément verrouillé : nouvelle tentative au prochain tour
  }
}

// Démarre la mise à jour périodique de la playlist pour une caméra
export function startPlaylist(cameraId: number) {
  if (playlistTimers.has(cameraId)) return;
  playlistTimers.set(cameraId, setInterval(() => writePlaylist(cameraId), 500));
}

export function stopPlaylist(cameraId: number) {
  const timer = playlistTimers.get(cameraId);
  if (timer) clearInterval(timer);
  playlistTimers.delete(cameraId);
}

// Arrête tout pour une caméra (suppression ou désactivation)
export function stopStream(cameraId: number): Promise<void> {
  targets.delete(cameraId);
  failures.delete(cameraId);
  const timer = retryTimers.get(cameraId);
  if (timer) {
    clearTimeout(timer);
    retryTimers.delete(cameraId);
  }
  return stopFeed(cameraId);
}

export function stopAllStreams(): Promise<void> {
  return Promise.all([...new Set([...targets.keys(), ...feeds.keys()])].map(stopStream)).then(
    () => undefined,
  );
}

setInterval(() => {
  for (const id of [...targets.keys()]) reconcile(id);
}, 15_000).unref();
