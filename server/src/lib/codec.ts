import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

// Sonde du codec vidéo d'une caméra (ffprobe), partagée par le direct (go2rtc) et le HLS (ffmpeg)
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
    fs.mkdirSync(config.dataDir, { recursive: true });
    fs.writeFileSync(codecCacheFile, JSON.stringify(cache, null, 2));
  } catch {
    // Cache non écrit : le codec sera simplement re-sondé au prochain démarrage
  }
}

// Codec vidéo du flux (ex. "h264", "hevc"), mis en cache par URL ; null si la caméra est injoignable
export function videoCodec(url: string): Promise<string | null> {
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

// Codec déjà connu (disque) pour cette caméra et cette URL, sans sonder la caméra
export function cachedCodec(cameraId: number, url: string): string | null {
  const entry = readCodecCache()[String(cameraId)];
  return entry && entry.fingerprint === urlFingerprint(url) ? entry.codec : null;
}

// Enregistre le codec sondé pour cette caméra et cette URL
export function saveCodec(cameraId: number, url: string, codec: string) {
  const cache = readCodecCache();
  cache[String(cameraId)] = { fingerprint: urlFingerprint(url), codec };
  writeCodecCache(cache);
}
