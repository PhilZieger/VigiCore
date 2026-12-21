import os from 'node:os';
import { z } from 'zod';
import { db } from '../db/index.js';

// Classes COCO proposées par le détecteur (identifiant du modèle => libellé affiché)
export const COCO_CLASSES: Record<number, string> = {
  0: 'personne',
  1: 'vélo',
  2: 'voiture',
  3: 'moto',
  5: 'bus',
  7: 'camion',
  14: 'oiseau',
  15: 'chat',
  16: 'chien',
  17: 'cheval',
  18: 'mouton',
  19: 'vache',
  20: 'éléphant',
  21: 'ours',
  22: 'zèbre',
  23: 'girafe',
};

export const MAX_CPU_THREADS = Math.max(1, os.cpus().length);
export const DEFAULT_CPU_THREADS = Math.min(4, MAX_CPU_THREADS);
export const DEFAULT_THRESHOLD = 0.15;

export interface ClassSetting {
  enabled: boolean;
  // Score minimal (0 à 1) pour retenir une détection de cette classe
  threshold: number;
}

export interface AiSettings {
  cpuThreads: number;
  // Analyse des tuiles pleine résolution : détecte mieux les petits objets, mais environ 5 fois plus de calcul
  tiles: boolean;
  classes: Record<number, ClassSetting>;
}

db.exec(`
  CREATE TABLE IF NOT EXISTS app_settings (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
  );
`);

const classSchema = z.object({
  enabled: z.boolean(),
  threshold: z.number().min(0.05).max(0.95),
});

export const aiSettingsSchema = z.object({
  cpuThreads: z.number().int().min(1).max(MAX_CPU_THREADS),
  tiles: z.boolean(),
  classes: z.record(z.string().regex(/^\d+$/), classSchema),
});

export function defaultAiSettings(): AiSettings {
  return {
    cpuThreads: DEFAULT_CPU_THREADS,
    tiles: true,
    classes: Object.fromEntries(
      Object.keys(COCO_CLASSES).map((id) => [Number(id), { enabled: true, threshold: DEFAULT_THRESHOLD }]),
    ),
  };
}

// Complète les classes absentes avec leurs valeurs par défaut
export function normalizeAiSettings(input: z.infer<typeof aiSettingsSchema>): AiSettings {
  const settings = defaultAiSettings();
  settings.cpuThreads = input.cpuThreads;
  settings.tiles = input.tiles;
  for (const id of Object.keys(COCO_CLASSES).map(Number)) {
    const c = input.classes[String(id)];
    if (c) settings.classes[id] = c;
  }
  return settings;
}

const readStmt = db.prepare("SELECT value FROM app_settings WHERE key = 'ai'");
const writeStmt = db.prepare(
  "INSERT INTO app_settings (key, value) VALUES ('ai', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
);

function load(): AiSettings {
  const row = readStmt.get() as { value: string } | undefined;
  if (!row) return defaultAiSettings();
  try {
    const parsed = aiSettingsSchema.safeParse(JSON.parse(row.value));
    return parsed.success ? normalizeAiSettings(parsed.data) : defaultAiSettings();
  } catch {
    return defaultAiSettings();
  }
}

let current: AiSettings = load();

export function getAiSettings(): AiSettings {
  return current;
}

export function saveAiSettings(settings: AiSettings): AiSettings {
  writeStmt.run(JSON.stringify(settings));
  current = settings;
  return current;
}
