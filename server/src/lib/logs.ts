import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

// Journal ffmpeg (stderr) par flux, ouvert en ajout pour garder l'historique entre redémarrages
export function openLog(name: string): number {
  const dir = path.join(config.dataDir, 'logs');
  fs.mkdirSync(dir, { recursive: true });
  return fs.openSync(path.join(dir, name), 'a');
}
