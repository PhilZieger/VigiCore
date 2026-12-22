import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { config } from '../config.js';
import { db } from '../db/index.js';
import { rtspWithCredentials } from './onvif.js';
import { appendLog } from './logs.js';
import { cachedCodec, saveCodec, videoCodec } from './codec.js';

// go2rtc : une seule connexion par caméra. Il sert le direct (WebSocket/MSE) et fournit un RTSP local
// que ffmpeg (HLS, détection, enregistrement) lit à la place de la caméra.
const API = 'http://127.0.0.1:1984';
const RTSP_LOCAL = 'rtsp://127.0.0.1:8554';

interface CameraRow {
  id: number;
  rtsp_url: string | null;
  live_rtsp_url: string | null;
  username: string;
  password: string;
  enabled: number;
}

const registered = new Map<number, string>(); // cameraId -> URL RTSP caméra enregistrée dans go2rtc
let child: ChildProcess | null = null;
let ready = false;
let stopping = false;
let restartTimer: NodeJS.Timeout | undefined;

export const go2rtcStreamName = (cameraId: number) => `cam${cameraId}`;

function configFile(): string {
  const file = path.join(config.dataDir, 'go2rtc.yaml');
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.writeFileSync(
    file,
    [
      'api:',
      '  listen: "127.0.0.1:1984"',
      'rtsp:',
      '  listen: "127.0.0.1:8554"',
      'webrtc:',
      '  listen: "127.0.0.1:8555"',
      'log:',
      '  level: info',
      '',
    ].join('\n'),
  );
  return file;
}

// URL RTSP complète (identifiants inclus) d'une caméra, même logique que le flux HLS
export function cameraInputUrl(row: CameraRow): string | null {
  const url = row.live_rtsp_url ?? row.rtsp_url;
  return url ? rtspWithCredentials(url, row.username, row.password) : null;
}

// Flux brut (seule connexion vers la caméra) : camN_raw
const rawStreamName = (cameraId: number) => `${go2rtcStreamName(cameraId)}_raw`;

async function putStream(name: string, src: string): Promise<void> {
  const res = await fetch(`${API}/api/streams?name=${encodeURIComponent(name)}&src=${encodeURIComponent(src)}`, {
    method: 'PUT',
  });
  if (!res.ok) throw new Error(`go2rtc: enregistrement de ${name} refusé (${res.status})`);
}

// Enregistre une caméra : camN_raw lit la caméra, camN la relit en local avec audio transcodé en AAC
// (les caméras envoient du G.711, illisible en MSE). Une seule session RTSP vers la caméra.
// Transport TCP forcé : en UDP, les paquets perdus cassent les images H.265 (« Could not find ref with POC »).
// Vidéo H.265 transcodée en H.264 : le navigateur ne décode pas le H.265 en MSE. H.264 : copie directe.
async function putCamera(cameraId: number, src: string): Promise<void> {
  appendLog(`live-${cameraId}.log`, 'Enregistrement go2rtc (TCP forcé pour le flux brut)');
  await putStream(rawStreamName(cameraId), `${src}#transport=tcp`);
  const codec = cachedCodec(cameraId, src) ?? (await videoCodec(src));
  if (codec) saveCodec(cameraId, src, codec);
  const video = codec === 'h264' ? 'copy' : 'h264';
  appendLog(`live-${cameraId}.log`, `Codec vidéo ${codec ?? 'inconnu'} : direct en ${video === 'copy' ? 'copie' : 'H.264 (transcodé)'}`);
  await putStream(
    go2rtcStreamName(cameraId),
    `ffmpeg:${RTSP_LOCAL}/${rawStreamName(cameraId)}#video=${video}#audio=aac`,
  );
  registered.set(cameraId, src);
}

// Enregistre la caméra dans go2rtc (sans effet si déjà enregistrée avec la même URL)
export async function registerCamera(row: CameraRow): Promise<boolean> {
  const src = cameraInputUrl(row);
  if (!ready || !src || row.enabled !== 1) return false;
  if (registered.get(row.id) === src) return true;
  try {
    await putCamera(row.id, src);
    return true;
  } catch (err) {
    appendLog(`live-${row.id}.log`, `ERREUR enregistrement go2rtc: ${(err as Error).message}`);
    return false;
  }
}

// Enregistre toutes les caméras actives (au démarrage et après un redémarrage de go2rtc)
export async function syncCameras(): Promise<void> {
  const rows = db.prepare('SELECT * FROM cameras WHERE enabled = 1').all() as CameraRow[];
  registered.clear();
  for (const row of rows) await registerCamera(row);
}

// Adresse RTSP locale si la caméra est enregistrée dans go2rtc, sinon l'URL directe (repli sûr)
export function feedInputUrl(cameraId: number, directUrl: string): string {
  if (!ready) return directUrl;
  const src = registered.get(cameraId);
  return src && src === directUrl ? `${RTSP_LOCAL}/${go2rtcStreamName(cameraId)}` : directUrl;
}

async function waitReady(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${API}/api`);
      if (res.ok) return true;
    } catch {
      // Pas encore démarré
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

function spawnGo2rtc() {
  fs.mkdirSync(path.join(config.dataDir, 'logs'), { recursive: true });
  const logFd = fs.openSync(path.join(config.dataDir, 'logs', 'go2rtc.log'), 'a');
  child = spawn(config.go2rtcPath, ['-config', configFile()], {
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
  });
  fs.closeSync(logFd);
  child.on('exit', () => {
    ready = false;
    child = null;
    if (stopping) return;
    // Redémarrage automatique : les caméras sont ré-enregistrées une fois go2rtc de nouveau disponible
    restartTimer = setTimeout(() => void startGo2rtc(), 3_000);
  });
}

export async function startGo2rtc(): Promise<boolean> {
  stopping = false;
  if (!child) spawnGo2rtc();
  ready = await waitReady(10_000);
  if (ready) await syncCameras();
  else console.error('go2rtc ne répond pas : repli sur les connexions directes');
  return ready;
}

export function isGo2rtcReady(): boolean {
  return ready;
}

export async function stopGo2rtc(): Promise<void> {
  stopping = true;
  ready = false;
  clearTimeout(restartTimer);
  registered.clear();
  if (child) {
    const proc = child;
    await new Promise<void>((resolve) => {
      proc.once('exit', () => resolve());
      proc.kill();
      setTimeout(resolve, 2_000);
    });
    child = null;
  }
}
