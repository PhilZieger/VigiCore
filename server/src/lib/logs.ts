import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

// Journal ffmpeg (stderr) par flux, ouvert en ajout pour garder l'historique entre redémarrages
export function openLog(name: string): number {
  const dir = path.join(config.dataDir, 'logs');
  fs.mkdirSync(dir, { recursive: true });
  return fs.openSync(path.join(dir, name), 'a');
}

// Ligne horodatée dans un journal (ex. live-3.log) pour suivre les événements d'une caméra
export function appendLog(name: string, message: string): void {
  try {
    const dir = path.join(config.dataDir, 'logs');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, name), `${new Date().toISOString()} ${message}\n`);
  } catch {
    // Journal indisponible : sans effet sur le direct
  }
}

// Dernières lignes d'un journal ; chaîne vide si absent
export function tailLog(name: string, lines = 200): string {
  try {
    const text = fs.readFileSync(path.join(config.dataDir, 'logs', name), 'utf8');
    return text.split(/\r?\n/).filter(Boolean).slice(-lines).join('\n');
  } catch {
    return '';
  }
}

// Masque les identifiants présents dans les URL RTSP avant de partager un journal
export function redact(text: string): string {
  return text.replace(/(rtsps?:\/\/)[^@\s/]+@/gi, '$1***@');
}
