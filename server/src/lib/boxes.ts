import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { config } from '../config.js';
import type { Detection } from './detector.js';

// Boîtes IA enregistrées avec les vidéos : un fichier JSONL par heure et par caméra
// (même dossier que les enregistrements). Ligne : { "at": <ms epoch>, "d": [...] }
export interface BoxFrame {
  at: number;
  detections: Detection[];
}

const HOUR_MS = 3_600_000;
const boxesDirFor = (cameraId: number) =>
  path.join(config.dataDir, 'recordings', String(cameraId), 'boxes');

// Clé horaire UTC : AAAAMMJJHH
const hourKey = (ms: number) => new Date(ms).toISOString().slice(0, 13).replace(/\D/g, '');
const fileFor = (cameraId: number, ms: number) =>
  path.join(boxesDirFor(cameraId), `boxes-${hourKey(ms)}.jsonl`);

const dirReady = new Set<number>();

export function appendBoxFrame(cameraId: number, at: number, detections: Detection[]) {
  const file = fileFor(cameraId, at);
  const line = `${JSON.stringify({ at, d: detections })}\n`;
  const write = () => fs.promises.appendFile(file, line).catch(() => undefined);
  if (dirReady.has(cameraId)) return void write();
  fs.promises
    .mkdir(boxesDirFor(cameraId), { recursive: true })
    .then(() => {
      dirReady.add(cameraId);
      return write();
    })
    .catch(() => undefined);
}

// Lit les trames dont l'horodatage tombe dans [from, to] (ms epoch)
export async function readBoxFrames(cameraId: number, from: number, to: number): Promise<BoxFrame[]> {
  const frames: BoxFrame[] = [];
  for (let t = Math.floor(from / HOUR_MS) * HOUR_MS; t <= to; t += HOUR_MS) {
    const file = fileFor(cameraId, t);
    if (!fs.existsSync(file)) continue;
    const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line) continue;
      try {
        const frame = JSON.parse(line) as { at: number; d: Detection[] };
        if (frame.at >= from && frame.at <= to) frames.push({ at: frame.at, detections: frame.d });
      } catch {
        // Ligne incomplète (écriture interrompue) : ignorée
      }
    }
  }
  return frames;
}

// Supprime les fichiers horaires plus anciens que la rétention
export function pruneBoxFiles(cameraId: number, cutoffMs: number) {
  const dir = boxesDirFor(cameraId);
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    const m = /^boxes-(\d{4})(\d{2})(\d{2})(\d{2})\.jsonl$/.exec(name);
    if (!m) continue;
    const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]));
    if (ms + HOUR_MS < cutoffMs) fs.rmSync(path.join(dir, name), { force: true });
  }
}
