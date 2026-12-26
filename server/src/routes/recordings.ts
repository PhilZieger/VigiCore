import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { authenticate, requireRole } from '../lib/auth.js';
import { recordingsDirFor } from '../lib/recorder.js';
import { readBoxFrames } from '../lib/boxes.js';

const boxesQuery = z.object({
  cameraId: z.coerce.number().int(),
  from: z.string().datetime(),
  to: z.string().datetime(),
});

const listQuery = z.object({
  cameraId: z.coerce.number().int().optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

interface RecordingRow {
  id: number;
  camera_id: number;
  camera_name: string;
  file: string;
  started_at: string;
  ended_at: string;
  size_bytes: number;
}

const toDto = (row: RecordingRow) => ({
  id: row.id,
  cameraId: row.camera_id,
  cameraName: row.camera_name,
  startedAt: row.started_at,
  endedAt: row.ended_at,
  sizeBytes: row.size_bytes,
});

const findRecording = (id: number) =>
  db
    .prepare(
      `SELECT r.*, c.name AS camera_name FROM recordings r
       JOIN cameras c ON c.id = r.camera_id WHERE r.id = ?`,
    )
    .get(id) as RecordingRow | undefined;

const filePathOf = (row: RecordingRow) => path.join(recordingsDirFor(row.camera_id), row.file);

export async function recordingRoutes(app: FastifyInstance) {
  const auth = { preHandler: [authenticate] };
  const writer = { preHandler: [authenticate, requireRole('admin', 'operator')] };

  app.get('/api/recordings', auth, async (request, reply) => {
    const parsed = listQuery.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Paramètres invalides', details: parsed.error.issues });
    }
    const { cameraId, from, to } = parsed.data;
    const conditions: string[] = [];
    const params: (number | string)[] = [];
    if (cameraId !== undefined) {
      conditions.push('r.camera_id = ?');
      params.push(cameraId);
    }
    // Un segment chevauche la plage s'il commence avant la fin et finit après le début
    if (to) {
      conditions.push('r.started_at < ?');
      params.push(new Date(to).toISOString());
    }
    if (from) {
      conditions.push('r.ended_at > ?');
      params.push(new Date(from).toISOString());
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = db
      .prepare(
        `SELECT r.*, c.name AS camera_name FROM recordings r
         JOIN cameras c ON c.id = r.camera_id
         ${where} ORDER BY r.started_at DESC LIMIT 500`,
      )
      .all(...params) as RecordingRow[];
    return rows.map(toDto);
  });

  // Mouvements logiciels (journal, y compris en enregistrement continu) sur une plage
  app.get<{ Querystring: { cameraId?: string; from?: string; to?: string } }>(
    '/api/motion/events',
    auth,
    async (request, reply) => {
      const parsed = listQuery.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Paramètres invalides', details: parsed.error.issues });
      }
      const { cameraId, from, to } = parsed.data;
      const conditions: string[] = [];
      const params: (number | string)[] = [];
      if (cameraId !== undefined) {
        conditions.push('camera_id = ?');
        params.push(cameraId);
      }
      if (to) {
        conditions.push('started_at < ?');
        params.push(new Date(to).toISOString());
      }
      if (from) {
        conditions.push('ended_at >= ?');
        params.push(new Date(from).toISOString());
      }
      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
      const rows = db
        .prepare(
          `SELECT id, camera_id, started_at, ended_at FROM motion_events ${where}
           ORDER BY started_at ASC LIMIT 2000`,
        )
        .all(...params) as { id: number; camera_id: number; started_at: string; ended_at: string }[];
      return rows.map((r) => ({
        id: r.id,
        cameraId: r.camera_id,
        startedAt: r.started_at,
        endedAt: r.ended_at,
      }));
    },
  );

  // Boîtes IA enregistrées sur une plage (affichage optionnel sur la lecture)
  app.get<{ Querystring: { cameraId?: string; from?: string; to?: string } }>(
    '/api/recordings/boxes',
    auth,
    async (request, reply) => {
      const parsed = boxesQuery.safeParse(request.query);
      if (!parsed.success) {
        return reply.code(400).send({ error: 'Paramètres invalides', details: parsed.error.issues });
      }
      const from = Date.parse(parsed.data.from);
      const to = Date.parse(parsed.data.to);
      if (!(to >= from) || to - from > 3_600_000 * 6) {
        return reply.code(400).send({ error: 'Plage invalide (6 h maximum)' });
      }
      return readBoxFrames(parsed.data.cameraId, from, to);
    },
  );

  // Lecture vidéo avec support des requêtes Range (avance rapide, reprise)
  app.get<{ Params: { id: string }; Querystring: { download?: string } }>(
    '/api/recordings/:id/file',
    auth,
    async (request, reply) => {
      const row = findRecording(Number(request.params.id));
      if (!row) return reply.code(404).send({ error: 'Enregistrement introuvable' });
      const full = filePathOf(row);
      if (!fs.existsSync(full)) return reply.code(404).send({ error: 'Fichier introuvable' });

      const { size } = fs.statSync(full);
      reply.header('Accept-Ranges', 'bytes');
      reply.type('video/mp4');
      if (request.query.download === '1') {
        reply.header('Content-Disposition', `attachment; filename="${row.file}"`);
      }

      const range = request.headers.range;
      if (!range) {
        reply.header('Content-Length', size);
        return reply.send(fs.createReadStream(full));
      }

      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      let start = 0;
      let end = size - 1;
      if (m && m[1] === '' && m[2]) {
        start = Math.max(size - Number(m[2]), 0);
      } else if (m && m[1]) {
        start = Number(m[1]);
        if (m[2]) end = Math.min(Number(m[2]), size - 1);
      }
      if (!m || start > end || start >= size) {
        return reply.code(416).header('Content-Range', `bytes */${size}`).send();
      }

      reply.code(206);
      reply.header('Content-Range', `bytes ${start}-${end}/${size}`);
      reply.header('Content-Length', end - start + 1);
      return reply.send(fs.createReadStream(full, { start, end }));
    },
  );

  app.delete<{ Params: { id: string } }>('/api/recordings/:id', writer, async (request, reply) => {
    const row = findRecording(Number(request.params.id));
    if (!row) return reply.code(404).send({ error: 'Enregistrement introuvable' });
    fs.rmSync(filePathOf(row), { force: true });
    db.prepare('DELETE FROM recordings WHERE id = ?').run(row.id);
    return reply.code(204).send();
  });
}
