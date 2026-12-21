import type { FastifyInstance } from 'fastify';
import { authenticate, requireRole } from '../lib/auth.js';
import {
  COCO_CLASSES,
  MAX_CPU_THREADS,
  aiSettingsSchema,
  getAiSettings,
  normalizeAiSettings,
  saveAiSettings,
  type AiSettings,
} from '../lib/aiSettings.js';

// Format exposé à l'interface : les classes sont listées avec leur libellé
const toDto = (s: AiSettings) => ({
  cpuThreads: s.cpuThreads,
  maxCpuThreads: MAX_CPU_THREADS,
  tiles: s.tiles,
  classes: Object.keys(COCO_CLASSES).map((id) => ({
    id: Number(id),
    label: COCO_CLASSES[Number(id)],
    enabled: s.classes[Number(id)]?.enabled ?? true,
    threshold: s.classes[Number(id)]?.threshold ?? 0.15,
  })),
});

export async function aiRoutes(app: FastifyInstance) {
  const reader = { preHandler: [authenticate, requireRole('admin', 'operator')] };
  const admin = { preHandler: [authenticate, requireRole('admin')] };

  app.get('/api/ai/settings', reader, async () => toDto(getAiSettings()));

  app.put('/api/ai/settings', admin, async (request, reply) => {
    const parsed = aiSettingsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Données invalides', details: parsed.error.issues });
    }
    return toDto(saveAiSettings(normalizeAiSettings(parsed.data)));
  });
}
