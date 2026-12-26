import fs from 'node:fs';
import Database from 'better-sqlite3';
import { config } from '../config.js';

fs.mkdirSync(config.dataDir, { recursive: true });

export const db = new Database(config.dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL CHECK (role IN ('admin', 'operator', 'viewer')),
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS cameras (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    host        TEXT NOT NULL,
    onvif_port  INTEGER NOT NULL DEFAULT 80,
    username    TEXT NOT NULL DEFAULT '',
    password    TEXT NOT NULL DEFAULT '',
    rtsp_url    TEXT,
    enabled     INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS recordings (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    camera_id   INTEGER NOT NULL REFERENCES cameras(id) ON DELETE CASCADE,
    file        TEXT NOT NULL,
    started_at  TEXT NOT NULL,
    ended_at    TEXT NOT NULL,
    size_bytes  INTEGER NOT NULL DEFAULT 0,
    UNIQUE (camera_id, file)
  );
  CREATE INDEX IF NOT EXISTS idx_recordings_camera_time ON recordings (camera_id, started_at);

  CREATE TABLE IF NOT EXISTS detection_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    camera_id   INTEGER NOT NULL REFERENCES cameras(id) ON DELETE CASCADE,
    label       TEXT NOT NULL,
    score       REAL NOT NULL,
    started_at  TEXT NOT NULL,
    ended_at    TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_detection_events_camera_time ON detection_events (camera_id, started_at);

  -- Mouvements détectés par analyse logicielle (affichés sur la frise, y compris en enregistrement continu)
  CREATE TABLE IF NOT EXISTS motion_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    camera_id   INTEGER NOT NULL REFERENCES cameras(id) ON DELETE CASCADE,
    started_at  TEXT NOT NULL,
    ended_at    TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_motion_events_camera_time ON motion_events (camera_id, started_at);

  CREATE TABLE IF NOT EXISTS notification_channels (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT NOT NULL CHECK (kind IN ('discord')),
    name        TEXT NOT NULL,
    target      TEXT NOT NULL,
    enabled     INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Migrations légères pour les bases créées avant l'enregistrement
const cameraColumns = (db.prepare('PRAGMA table_info(cameras)').all() as { name: string }[]).map(
  (c) => c.name,
);
if (!cameraColumns.includes('record_enabled')) {
  db.exec('ALTER TABLE cameras ADD COLUMN record_enabled INTEGER NOT NULL DEFAULT 0');
}
if (!cameraColumns.includes('retention_days')) {
  db.exec('ALTER TABLE cameras ADD COLUMN retention_days INTEGER NOT NULL DEFAULT 7');
}
// Profil ONVIF choisi pour le direct et pour l'enregistrement (NULL = profil par défaut, rtsp_url)
for (const [column, type] of [
  ['live_profile', 'TEXT'],
  ['live_rtsp_url', 'TEXT'],
  ['record_profile', 'TEXT'],
  ['record_rtsp_url', 'TEXT'],
  ['detect_enabled', 'INTEGER NOT NULL DEFAULT 0'],
  ['detect_interval_ms', 'INTEGER NOT NULL DEFAULT 1000'],
  ['notify_enabled', 'INTEGER NOT NULL DEFAULT 0'],
  ['record_mode', "TEXT NOT NULL DEFAULT 'continuous' CHECK (record_mode IN ('continuous', 'detection'))"],
  // Déclencheur du mode « détection » : IA (YOLO) ou mouvement logiciel (sans IA)
  ['record_source', "TEXT NOT NULL DEFAULT 'ai' CHECK (record_source IN ('ai', 'motion'))"],
  // Sensibilité du mouvement : pourcentage de pixels modifiés (1 à 50)
  ['motion_threshold', 'INTEGER NOT NULL DEFAULT 5 CHECK (motion_threshold BETWEEN 1 AND 50)'],
] as const) {
  if (!cameraColumns.includes(column)) {
    db.exec(`ALTER TABLE cameras ADD COLUMN ${column} ${type}`);
  }
}
// Seuil décimal (0,1 à 50 %) : colonne sans contrainte, car l'ancienne ne accepte que les entiers 1 à 50
if (!cameraColumns.includes('motion_sensitivity')) {
  db.exec('ALTER TABLE cameras ADD COLUMN motion_sensitivity REAL NOT NULL DEFAULT 5');
  db.exec('UPDATE cameras SET motion_sensitivity = motion_threshold');
}
