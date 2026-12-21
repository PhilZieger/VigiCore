import type { FastifyInstance } from 'fastify';
import { db } from '../db/index.js';
import { authenticate } from '../lib/auth.js';
import { getLiveDetections } from '../lib/detector.js';

interface EventRow {
  id: number;
  camera_id: number;
  camera_name: string;
  label: string;
  score: number;
  started_at: string;
  ended_at: string;
}

export async function detectionRoutes(app: FastifyInstance) {
  const auth = { preHandler: [authenticate] };

  // Détections en cours (dernières secondes), par caméra
  app.get('/api/detections/live', auth, async () => getLiveDetections());

  // Historique des événements de détection
  app.get<{ Querystring: { cameraId?: string; limit?: string } }>(
    '/api/detections/events',
    auth,
    async (request) => {
      const limit = Math.min(Math.max(Number(request.query.limit) || 100, 1), 500);
      const cameraId = request.query.cameraId ? Number(request.query.cameraId) : null;
      const rows = db
        .prepare(
          `SELECT e.id, e.camera_id, c.name AS camera_name, e.label, e.score, e.started_at, e.ended_at
           FROM detection_events e JOIN cameras c ON c.id = e.camera_id
           WHERE (? IS NULL OR e.camera_id = ?)
           ORDER BY e.started_at DESC LIMIT ?`,
        )
        .all(cameraId, cameraId, limit) as EventRow[];
      return rows.map((r) => ({
        id: r.id,
        cameraId: r.camera_id,
        cameraName: r.camera_name,
        label: r.label,
        score: r.score,
        startedAt: r.started_at,
        endedAt: r.ended_at,
      }));
    },
  );
}
