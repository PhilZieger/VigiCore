import type { FastifyInstance } from 'fastify';
import { authenticate, requireRole } from '../lib/auth.js';
import { indexRecordings } from '../lib/recorder.js';
import {
  enforceStorageLimit,
  getStorageStatus,
  saveStorageSettings,
  storageSettingsSchema,
} from '../lib/storage.js';

export async function storageRoutes(app: FastifyInstance) {
  const admin = { preHandler: [authenticate, requireRole('admin')] };

  app.get('/api/storage', admin, async () => getStorageStatus());

  app.put('/api/storage', admin, async (request, reply) => {
    const parsed = storageSettingsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Paramètres invalides', details: parsed.error.issues });
    }
    saveStorageSettings(parsed.data);
    indexRecordings();
    enforceStorageLimit();
    return getStorageStatus();
  });
}
