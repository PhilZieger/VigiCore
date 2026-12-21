import { spawn } from 'node:child_process';
import { db } from '../db/index.js';
import { config } from '../config.js';
import { FRAME_H, FRAME_W } from './streams.js';

// Délai minimal entre deux alertes pour une même caméra et une même classe (anti-spam)
const COOLDOWN_MS = 60_000;
const SEND_TIMEOUT_MS = 5_000;
const ENCODE_TIMEOUT_MS = 5_000;
const lastSent = new Map<string, number>();

// Webhook Discord uniquement : évite d'envoyer vers une URL arbitraire
export const DISCORD_WEBHOOK = /^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[\w-]+$/;

export interface ChannelRow {
  id: number;
  kind: 'discord';
  name: string;
  target: string;
  enabled: number;
  created_at: string;
}

// Convertit une image RGB brute (FRAME_W x FRAME_H) en JPEG via ffmpeg
function encodeJpeg(raw: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      config.ffmpegPath,
      ['-hide_banner', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${FRAME_W}x${FRAME_H}`,
        '-i', 'pipe:0', '-frames:v', '1', '-q:v', '5', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1'],
      { windowsHide: true },
    );
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => proc.kill('SIGKILL'), ENCODE_TIMEOUT_MS);
    proc.stdout.on('data', (c: Buffer) => chunks.push(c));
    proc.stdin.on('error', () => {});
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`ffmpeg a quitté avec le code ${code}`));
    });
    proc.stdin.end(raw);
  });
}

async function sendDiscord(webhookUrl: string, content: string, jpeg?: Buffer): Promise<void> {
  const signal = AbortSignal.timeout(SEND_TIMEOUT_MS);
  let res: Response;
  if (jpeg) {
    // Message avec pièce jointe : multipart/form-data (payload_json + files[0])
    const form = new FormData();
    form.append(
      'payload_json',
      JSON.stringify({ content, attachments: [{ id: 0, filename: 'detection.jpg' }] }),
    );
    form.append('files[0]', new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }), 'detection.jpg');
    res = await fetch(webhookUrl, { method: 'POST', body: form, signal });
  } else {
    res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
      signal,
    });
  }
  if (!res.ok) throw new Error(`Discord a répondu ${res.status}`);
}

// Envoie un message à tous les canaux activés (les erreurs sont journalisées, jamais propagées)
async function broadcast(content: string, jpeg?: Buffer): Promise<void> {
  const channels = db
    .prepare('SELECT * FROM notification_channels WHERE enabled = 1')
    .all() as ChannelRow[];
  await Promise.all(
    channels.map((ch) =>
      sendDiscord(ch.target, content, jpeg).catch((err) =>
        console.error(`[notify] canal « ${ch.name} » : ${(err as Error).message}`),
      ),
    ),
  );
}

// Alerte de détection : appelée à l'ouverture d'un événement, sans bloquer l'analyse.
// `frame` est l'image RGB brute au moment de la détection (jointe en JPEG si possible).
export function notifyDetection(cameraId: number, label: string, score: number, frame?: Buffer): void {
  if (db.prepare('SELECT notify_enabled FROM cameras WHERE id = ?').pluck().get(cameraId) !== 1) return;

  const key = `${cameraId}:${label}`;
  const now = Date.now();
  if (now - (lastSent.get(key) ?? 0) < COOLDOWN_MS) return;
  lastSent.set(key, now);

  const cameraName = db.prepare('SELECT name FROM cameras WHERE id = ?').pluck().get(cameraId) as
    | string
    | undefined;
  const time = new Date(now).toLocaleTimeString('fr-FR');
  const content = `🚨 **${label}** détecté(e) sur **${cameraName ?? `caméra ${cameraId}`}** à ${time} (confiance ${Math.round(score * 100)} %)`;
  // Copie : le tampon source peut être réutilisé par le flux après l'appel
  const raw = frame ? Buffer.from(frame) : null;
  void (async () => {
    let jpeg: Buffer | undefined;
    if (raw) {
      try {
        jpeg = await encodeJpeg(raw);
      } catch (err) {
        console.warn(`[notify] capture impossible : ${(err as Error).message}`);
      }
    }
    await broadcast(content, jpeg);
  })();
}

// Message de test envoyé à un canal précis
export async function sendTest(target: string): Promise<void> {
  await sendDiscord(target, '✅ VigiCore : notification de test reçue.');
}
