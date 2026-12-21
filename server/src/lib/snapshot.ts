import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { config } from '../config.js';
import { ensureStream, streamDirFor, touchStream } from './streams.js';

// Le flux HLS est considéré actif si sa playlist a été écrite récemment
const LIVE_MAX_AGE_MS = 10_000;

// Décode une image JPEG depuis une entrée ffmpeg (segment HLS)
function decodeJpeg(inputArgs: string[]): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const proc = spawn(
      config.ffmpegPath,
      [
        '-hide_banner',
        '-loglevel', 'error',
        ...inputArgs,
        '-frames:v', '1',
        '-vf', 'scale=640:-2',
        '-c:v', 'mjpeg',
        '-f', 'image2pipe',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true },
    );
    const chunks: Buffer[] = [];
    proc.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    proc.on('error', () => resolve(null));
    proc.on('close', () => {
      const image = Buffer.concat(chunks);
      resolve(image.length > 0 ? image : null);
    });
  });
}

// Image courante d'une caméra : lit le flux HLS, et le démarre si besoin (sans ouvrir de session RTSP en double)
export async function liveFrame(cameraId: number, rtspUrl: string): Promise<Buffer | null> {
  const active = await frameFromActiveStream(cameraId);
  if (active) {
    touchStream(cameraId);
    return active;
  }
  ensureStream(cameraId, rtspUrl);
  for (let attempt = 0; attempt < 10; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const frame = await frameFromActiveStream(cameraId);
    if (frame) return frame;
  }
  return null;
}

// Dernière image du flux déjà ouvert (enregistrement, détection ou direct) : aucune connexion RTSP supplémentaire.
// Renvoie null si aucun flux n'est actif.
export async function frameFromActiveStream(cameraId: number): Promise<Buffer | null> {
  const dir = streamDirFor(cameraId);
  const playlist = path.join(dir, 'index.m3u8');
  try {
    if (Date.now() - fs.statSync(playlist).mtimeMs > LIVE_MAX_AGE_MS) return null;
    const entries = fs
      .readFileSync(playlist, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '' && !line.startsWith('#'));
    // Le dernier segment peut encore être en cours d'écriture : on prend l'avant-dernier
    const name = entries[entries.length - 2] ?? entries[entries.length - 1];
    if (!name) return null;
    return await decodeJpeg(['-i', path.join(dir, path.basename(name))]);
  } catch {
    return null;
  }
}
