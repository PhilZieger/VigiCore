import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { authenticate, requireRole } from '../lib/auth.js';
import { listProfiles, rtspWithCredentials } from '../lib/onvif.js';
import { captureFrame } from '../lib/preview.js';
import { liveFrame } from '../lib/snapshot.js';
import { recordingsDirFor, stopRecorderFor, syncRecorders } from '../lib/recorder.js';
import { stopStream } from '../lib/streams.js';
import { syncDetectors } from '../lib/detector.js';
import fs from 'node:fs';

// Sans valeurs par défaut : une mise à jour partielle ne doit pas réinitialiser les champs absents
const cameraFields = z.object({
  name: z.string().min(1).max(100),
  host: z.string().min(1).max(255),
  onvifPort: z.number().int().min(1).max(65535),
  username: z.string().max(100),
  password: z.string().max(256),
  rtspUrl: z.string().max(500).nullable().optional(),
  enabled: z.boolean(),
  recordEnabled: z.boolean(),
  recordMode: z.enum(['continuous', 'detection']),
  // Déclencheur du mode détection : IA ou mouvement logiciel
  recordSource: z.enum(['ai', 'motion']),
  motionThreshold: z.number().min(0.1).max(50).multipleOf(0.1),
  retentionDays: z.number().int().min(1).max(365),
  // Jeton ONVIF du profil ; null = revenir au profil par défaut
  liveProfile: z.string().max(100).nullable().optional(),
  recordProfile: z.string().max(100).nullable().optional(),
  detectEnabled: z.boolean(),
  detectIntervalMs: z.number().int().min(250).max(10_000),
  notifyEnabled: z.boolean(),
});

// Valeurs par défaut uniquement à la création
const cameraInput = cameraFields.extend({
  onvifPort: cameraFields.shape.onvifPort.default(80),
  username: cameraFields.shape.username.default(''),
  password: cameraFields.shape.password.default(''),
  enabled: cameraFields.shape.enabled.default(true),
  recordEnabled: cameraFields.shape.recordEnabled.default(false),
  recordMode: cameraFields.shape.recordMode.default('continuous'),
  recordSource: cameraFields.shape.recordSource.default('ai'),
  motionThreshold: cameraFields.shape.motionThreshold.default(5),
  retentionDays: cameraFields.shape.retentionDays.default(7),
  detectEnabled: cameraFields.shape.detectEnabled.default(false),
  detectIntervalMs: cameraFields.shape.detectIntervalMs.default(1000),
  notifyEnabled: cameraFields.shape.notifyEnabled.default(false),
});

const cameraUpdate = cameraFields.partial();

interface CameraRow {
  id: number;
  name: string;
  host: string;
  onvif_port: number;
  username: string;
  password: string;
  rtsp_url: string | null;
  live_rtsp_url: string | null;
  live_profile: string | null;
  record_rtsp_url: string | null;
  record_profile: string | null;
  enabled: number;
  record_enabled: number;
  record_mode: 'continuous' | 'detection';
  record_source: 'ai' | 'motion';
  motion_sensitivity: number;
  retention_days: number;  detect_enabled: number;
  detect_interval_ms: number;
  notify_enabled: number;
  created_at: string;
  updated_at: string;
}

// Le mot de passe de la caméra n'est jamais renvoyé par l'API
const toDto = (row: CameraRow) => ({
  id: row.id,
  name: row.name,
  host: row.host,
  onvifPort: row.onvif_port,
  username: row.username,
  hasPassword: row.password.length > 0,
  rtspUrl: row.live_rtsp_url ?? row.rtsp_url,
  liveProfile: row.live_profile,
  recordProfile: row.record_profile,
  enabled: row.enabled === 1,
  recordEnabled: row.record_enabled === 1,
  recordMode: row.record_mode,
  recordSource: row.record_source,
  motionThreshold: row.motion_sensitivity,
  retentionDays: row.retention_days,
  detectEnabled: row.detect_enabled === 1,
  detectIntervalMs: row.detect_interval_ms,
  notifyEnabled: row.notify_enabled === 1,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

// Cache des vignettes : une capture par caméra au plus toutes les 60 s, les requêtes simultanées partagent la même capture
const SNAPSHOT_TTL_MS = 60_000;
const snapshotCache = new Map<number, { image: Buffer; at: number }>();
const snapshotPending = new Map<number, Promise<Buffer>>();

async function cachedSnapshot(id: number, capture: () => Promise<Buffer>): Promise<Buffer> {
  const cached = snapshotCache.get(id);
  if (cached && Date.now() - cached.at < SNAPSHOT_TTL_MS) return cached.image;
  const pending = snapshotPending.get(id);
  if (pending) return pending;
  const job = capture()
    .then((image) => {
      snapshotCache.set(id, { image, at: Date.now() });
      return image;
    })
    .finally(() => snapshotPending.delete(id));
  snapshotPending.set(id, job);
  return job;
}

const findCamera = (id: number) =>
  db.prepare('SELECT * FROM cameras WHERE id = ?').get(id) as CameraRow | undefined;

// Identifiants de connexion à la caméra (ONVIF) depuis la base
const onvifTarget = (row: Pick<CameraRow, 'host' | 'onvif_port' | 'username' | 'password'>) => ({
  host: row.host,
  onvifPort: row.onvif_port,
  username: row.username,
  password: row.password,
});

// URL RTSP (sans identifiants) du profil demandé, relue depuis la caméra pour ne jamais accepter une URL arbitraire
async function profileUrl(target: ReturnType<typeof onvifTarget>, token: string): Promise<string> {
  let profiles;
  try {
    profiles = await listProfiles(target);
  } catch (err) {
    throw new Error(`Caméra injoignable : ${(err as Error).message}`);
  }
  const profile = profiles.find((p) => p.token === token);
  if (!profile) throw new Error('Profil introuvable sur la caméra');
  return profile.rtspUrl;
}

export async function cameraRoutes(app: FastifyInstance) {
  const auth = { preHandler: [authenticate] };
  const writer = { preHandler: [authenticate, requireRole('admin', 'operator')] };

  app.get('/api/cameras', auth, async () => {
    const rows = db.prepare('SELECT * FROM cameras ORDER BY name').all() as CameraRow[];
    return rows.map(toDto);
  });

  app.get<{ Params: { id: string } }>('/api/cameras/:id', auth, async (request, reply) => {
    const row = findCamera(Number(request.params.id));
    if (!row) return reply.code(404).send({ error: 'Caméra introuvable' });
    return toDto(row);
  });

  // Liste des profils vidéo disponibles sur la caméra
  app.get<{ Params: { id: string } }>('/api/cameras/:id/profiles', auth, async (request, reply) => {
    const row = findCamera(Number(request.params.id));
    if (!row) return reply.code(404).send({ error: 'Caméra introuvable' });
    try {
      const profiles = await listProfiles(onvifTarget(row));
      return profiles.map(({ token, name, resolution }) => ({ token, name, resolution }));
    } catch (err) {
      return reply.code(502).send({ error: `Profils indisponibles : ${(err as Error).message}` });
    }
  });

  // Aperçu d'un profil : une image JPEG capturée depuis le flux
  app.get<{ Params: { id: string; token: string } }>(
    '/api/cameras/:id/profiles/:token/preview',
    auth,
    async (request, reply) => {
      const row = findCamera(Number(request.params.id));
      if (!row) return reply.code(404).send({ error: 'Caméra introuvable' });
      try {
        const profile = (await listProfiles(onvifTarget(row))).find(
          (p) => p.token === request.params.token,
        );
        if (!profile) return reply.code(404).send({ error: 'Profil introuvable' });
        const image = await captureFrame(rtspWithCredentials(profile.rtspUrl, row.username, row.password));
        return reply.type('image/jpeg').header('Cache-Control', 'no-store').send(image);
      } catch (err) {
        return reply.code(502).send({ error: `Aperçu indisponible : ${(err as Error).message}` });
      }
    },
  );

  // Vignette de la caméra pour les cartes : capture mise en cache pour limiter la charge ffmpeg
  app.get<{ Params: { id: string } }>('/api/cameras/:id/snapshot', auth, async (request, reply) => {
    const row = findCamera(Number(request.params.id));
    if (!row) return reply.code(404).send({ error: 'Caméra introuvable' });
    const rtsp = row.live_rtsp_url ?? row.rtsp_url;
    if (!rtsp) return reply.code(409).send({ error: 'Aucun flux configuré' });
    try {
      const url = rtspWithCredentials(rtsp, row.username, row.password);
      const image = await cachedSnapshot(row.id, async () =>
        (row.enabled === 1 ? await liveFrame(row.id, url) : null) ?? captureFrame(url),
      );
      return reply.type('image/jpeg').header('Cache-Control', 'no-store').send(image);
    } catch (err) {
      return reply.code(502).send({ error: `Aperçu indisponible : ${(err as Error).message}` });
    }
  });

  app.post('/api/cameras', writer, async (request, reply) => {
    const parsed = cameraInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Données invalides', details: parsed.error.issues });
    }
    const c = parsed.data;
    const info = db
      .prepare(
        `INSERT INTO cameras (name, host, onvif_port, username, password, rtsp_url, enabled, record_enabled, record_mode, record_source, motion_sensitivity, retention_days, detect_enabled, detect_interval_ms, notify_enabled)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        c.name,
        c.host,
        c.onvifPort,
        c.username,
        c.password,
        c.rtspUrl ?? null,
        c.enabled ? 1 : 0,
        c.recordEnabled ? 1 : 0,
        c.recordMode,
        c.recordSource,
        c.motionThreshold,
        c.retentionDays,
        c.detectEnabled ? 1 : 0,
        c.detectIntervalMs,
        c.notifyEnabled ? 1 : 0,
      );
    syncRecorders();
    syncDetectors();
    return reply.code(201).send(toDto(findCamera(Number(info.lastInsertRowid))!));
  });

  app.patch<{ Params: { id: string } }>('/api/cameras/:id', writer, async (request, reply) => {
    const id = Number(request.params.id);
    const existing = findCamera(id);
    if (!existing) return reply.code(404).send({ error: 'Caméra introuvable' });

    const parsed = cameraUpdate.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Données invalides', details: parsed.error.issues });
    }
    const c = parsed.data;
    // Un identifiant ou mot de passe vide dans la mise à jour conserve l'ancien
    const username = c.username ? c.username : existing.username;
    const password = c.password ? c.password : existing.password;
    const target = {
      host: c.host ?? existing.host,
      onvifPort: c.onvifPort ?? existing.onvif_port,
      username,
      password,
    };

    let liveUrl = c.rtspUrl !== undefined ? c.rtspUrl : (existing.live_rtsp_url ?? existing.rtsp_url);
    let liveProfile = existing.live_profile;
    let recordUrl = existing.record_rtsp_url;
    let recordProfile = existing.record_profile;
    try {
      if (c.liveProfile !== undefined) {
        liveProfile = c.liveProfile;
        if (c.liveProfile) liveUrl = await profileUrl(target, c.liveProfile);
      }
      if (c.recordProfile !== undefined) {
        recordProfile = c.recordProfile;
        recordUrl = c.recordProfile ? await profileUrl(target, c.recordProfile) : null;
      }
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }

    db.prepare(
      `UPDATE cameras SET
         name = ?, host = ?, onvif_port = ?, username = ?, password = ?,
         rtsp_url = ?, live_rtsp_url = ?, live_profile = ?, record_rtsp_url = ?, record_profile = ?,
         enabled = ?, record_enabled = ?, record_mode = ?, record_source = ?, motion_sensitivity = ?, retention_days = ?,
         detect_enabled = ?, detect_interval_ms = ?, notify_enabled = ?, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(
      c.name ?? existing.name,
      target.host,
      target.onvifPort,
      username,
      password,
      liveUrl ?? null,
      liveUrl ?? null,
      liveProfile,
      recordUrl,
      recordProfile,
      c.enabled !== undefined ? (c.enabled ? 1 : 0) : existing.enabled,
      c.recordEnabled !== undefined ? (c.recordEnabled ? 1 : 0) : existing.record_enabled,
      c.recordMode ?? existing.record_mode,
      c.recordSource ?? existing.record_source,
      c.motionThreshold ?? existing.motion_sensitivity,
      c.retentionDays ?? existing.retention_days,
      c.detectEnabled !== undefined ? (c.detectEnabled ? 1 : 0) : existing.detect_enabled,
      c.detectIntervalMs ?? existing.detect_interval_ms,
      c.notifyEnabled !== undefined ? (c.notifyEnabled ? 1 : 0) : existing.notify_enabled,
      id,
    );

    // Flux modifié : on relance le live et l'enregistrement pour appliquer le nouveau profil
    const streamChanged =
      liveUrl !== (existing.live_rtsp_url ?? existing.rtsp_url) || recordUrl !== existing.record_rtsp_url;
    if (streamChanged) {
      await stopRecorderFor(id);
      await stopStream(id);
    }
    syncRecorders();
    syncDetectors();
    return toDto(findCamera(id)!);
  });

  app.delete<{ Params: { id: string } }>('/api/cameras/:id', writer, async (request, reply) => {
    const id = Number(request.params.id);
    const info = db.prepare('DELETE FROM cameras WHERE id = ?').run(id);
    if (info.changes === 0) return reply.code(404).send({ error: 'Caméra introuvable' });
    await stopRecorderFor(id);
    await stopStream(id);
    syncDetectors();
    fs.rmSync(recordingsDirFor(id), { recursive: true, force: true });
    return reply.code(204).send();
  });
}
