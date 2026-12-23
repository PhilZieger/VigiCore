import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { authenticate, requireRole } from '../lib/auth.js';
import { config } from '../config.js';

const feedbackInput = z.object({
  kind: z.enum(['bug', 'suggestion']),
  title: z.string().trim().min(3).max(120),
  message: z.string().trim().min(10).max(2000),
  contact: z.string().trim().email().max(254).optional(),
  context: z
    .object({
      section: z.string().max(300),
      userAgent: z.string().max(1000),
      language: z.string().max(50),
      timezone: z.string().max(100),
      screen: z.string().max(100),
      cpuCores: z.number().int().nonnegative().nullable(),
      gpu: z.string().max(300).nullable(),
    })
    .optional(),
});

// Les retours ne sont jamais stockés localement : ils sont transmis au relais, qui les poste sur Discord
export async function feedbackRoutes(app: FastifyInstance) {
  const admin = { preHandler: [authenticate, requireRole('admin')] };

  app.post('/api/feedback', admin, async (request, reply) => {
    const parsed = feedbackInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Données invalides', details: parsed.error.issues });
    }
    if (!config.feedbackRelayUrl.startsWith('https://') || config.feedbackRelayUrl.includes('RELAIS-A-DEFINIR')) {
      return reply.code(503).send({ error: 'Envoi des retours non configuré' });
    }
    try {
      const res = await fetch(config.feedbackRelayUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          site: 'VigiCore',
          kind: parsed.data.kind,
          title: parsed.data.title,
          message: parsed.data.message,
          username: request.user.username,
          contact: parsed.data.contact,
          context: parsed.data.context,
          createdAt: new Date().toISOString(),
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        request.log.warn({ status: res.status }, 'Relais retours : réponse en erreur');
        return reply.code(502).send({ error: "Le retour n'a pas pu être envoyé, réessayez plus tard" });
      }
    } catch (err) {
      request.log.warn({ err }, 'Relais retours : envoi impossible');
      return reply.code(502).send({ error: "Le retour n'a pas pu être envoyé, réessayez plus tard" });
    }
    return reply.code(202).send({ ok: true });
  });
}
