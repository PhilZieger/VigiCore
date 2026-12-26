import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { config } from '../config.js';
import { db } from '../db/index.js';
import { pruneBoxFiles } from './boxes.js';

// 1 Go = 10^9 octets, comme dans l'interface
const GB = 1_000_000_000;
// Les segments récents sont peut-être encore en cours d'écriture
const PROTECT_MS = 2 * 60_000;

export const storageSettingsSchema = z.object({
  // Espace maximal occupé par les enregistrements (0 = illimité)
  maxGb: z.number().min(0).max(1_000_000),
  // Espace à toujours laisser libre sur le disque (0 = désactivé)
  minFreeGb: z.number().min(0).max(10_000),
});

export type StorageSettings = z.infer<typeof storageSettingsSchema>;

const DEFAULT_SETTINGS: StorageSettings = { maxGb: 0, minFreeGb: 2 };

db.exec(`
  CREATE TABLE IF NOT EXISTS app_settings (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
  );
`);

// Premier démarrage : une installation qui a déjà des vidéos n'active aucune suppression d'elle-même
const hasRecordings = db.prepare('SELECT 1 FROM recordings LIMIT 1').get() !== undefined;
db.prepare("INSERT OR IGNORE INTO app_settings (key, value) VALUES ('storage', ?)").run(
  JSON.stringify(hasRecordings ? { maxGb: 0, minFreeGb: 0 } : DEFAULT_SETTINGS),
);

const readStmt = db.prepare("SELECT value FROM app_settings WHERE key = 'storage'");
const writeStmt = db.prepare(
  "INSERT INTO app_settings (key, value) VALUES ('storage', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
);

export function getStorageSettings(): StorageSettings {
  const row = readStmt.get() as { value: string } | undefined;
  if (!row) return DEFAULT_SETTINGS;
  try {
    const parsed = storageSettingsSchema.safeParse(JSON.parse(row.value));
    return parsed.success ? parsed.data : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveStorageSettings(settings: StorageSettings) {
  writeStmt.run(JSON.stringify(settings));
}

const usedBytes = () =>
  (db.prepare('SELECT COALESCE(SUM(size_bytes), 0) AS total FROM recordings').get() as { total: number }).total;

function diskSpace() {
  const stat = fs.statfsSync(config.dataDir);
  return { freeBytes: stat.bavail * stat.bsize, totalBytes: stat.blocks * stat.bsize };
}

export function getStorageStatus() {
  const oldest = db.prepare('SELECT MIN(started_at) AS at FROM recordings').get() as { at: string | null };
  return { ...getStorageSettings(), usedBytes: usedBytes(), ...diskSpace(), oldestRecordingAt: oldest.at };
}

// Rotation : supprime les enregistrements les plus anciens (toutes caméras) tant qu'une limite est dépassée
export function enforceStorageLimit() {
  const { maxGb, minFreeGb } = getStorageSettings();
  const overQuota = maxGb > 0 ? usedBytes() - maxGb * GB : 0;
  const missingFree = minFreeGb > 0 ? minFreeGb * GB - diskSpace().freeBytes : 0;
  let excess = Math.max(overQuota, missingFree);
  if (excess <= 0) return;

  const candidates = db
    .prepare('SELECT id, camera_id, file, ended_at, size_bytes FROM recordings WHERE ended_at < ? ORDER BY started_at')
    .all(new Date(Date.now() - PROTECT_MS).toISOString()) as {
    id: number;
    camera_id: number;
    file: string;
    ended_at: string;
    size_bytes: number;
  }[];
  const remove = db.prepare('DELETE FROM recordings WHERE id = ?');
  // Dernière fin supprimée par caméra, pour nettoyer les données associées
  const removedUntil = new Map<number, string>();
  let count = 0;
  for (const row of candidates) {
    if (excess <= 0) break;
    try {
      fs.rmSync(path.join(config.dataDir, 'recordings', String(row.camera_id), row.file), { force: true });
    } catch {
      continue;
    }
    remove.run(row.id);
    excess -= row.size_bytes;
    count++;
    removedUntil.set(row.camera_id, row.ended_at);
  }

  for (const [cameraId, until] of removedUntil) {
    db.prepare('DELETE FROM motion_events WHERE camera_id = ? AND ended_at <= ?').run(cameraId, until);
    pruneBoxFiles(cameraId, Date.parse(until));
  }
  if (count > 0) console.log(`[storage] limite d'espace : ${count} ancien(s) enregistrement(s) supprimé(s)`);
}
