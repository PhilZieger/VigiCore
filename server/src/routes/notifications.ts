import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { authenticate, requireRole } from '../lib/auth.js';
import { DISCORD_WEBHOOK, sendTest, type ChannelRow } from '../lib/notify.js';

const channelInput = z.object({
  name: z.string().min(1).max(100),
  kind: z.literal('discord').default('discord'),
  target: z.string().max(300).regex(DISCORD_WEBHOOK, 'URL de webhook Discord invalide'),
  enabled: z.boolean().default(true),
});
const channelUpdate = channelInput.partial();

// L'URL du webhook est un secret : on n'expose que la fin
const maskTarget = (target: string) => `…${target.slice(-6)}`;

const toDto = (row: ChannelRow) => ({
  id: row.id,
  kind: row.kind,
  name: row.name,
  target: maskTarget(row.target),
  enabled: row.enabled === 1,
  createdAt: row.created_at,
});

const findChannel = (id: number) =>
  db.prepare('SELECT * FROM notification_channels WHERE id = ?').get(id) as ChannelRow | undefined;

export async function notificationRoutes(app: FastifyInstance) {
  const auth = { preHandler: [authenticate] };
  const writer = { preHandler: [authenticate, requireRole('admin', 'operator')] };

  app.get('/api/notifications/channels', auth, async () => {
    const rows = db.prepare('SELECT * FROM notification_channels ORDER BY id').all() as ChannelRow[];
    return rows.map(toDto);
  });

  app.post('/api/notifications/channels', writer, async (request, reply) => {
    const parsed = channelInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Données invalides', details: parsed.error.issues });
    }
    const c = parsed.data;
    const info = db
      .prepare('INSERT INTO notification_channels (kind, name, target, enabled) VALUES (?, ?, ?, ?)')
      .run(c.kind, c.name, c.target, c.enabled ? 1 : 0);
    return reply.code(201).send(toDto(findChannel(Number(info.lastInsertRowid))!));
  });

  app.patch<{ Params: { id: string } }>('/api/notifications/channels/:id', writer, async (request, reply) => {
    const existing = findChannel(Number(request.params.id));
    if (!existing) return reply.code(404).send({ error: 'Canal introuvable' });
    const parsed = channelUpdate.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Données invalides', details: parsed.error.issues });
    }
    const c = parsed.data;
    db.prepare('UPDATE notification_channels SET name = ?, target = ?, enabled = ? WHERE id = ?').run(
      c.name ?? existing.name,
      c.target ?? existing.target,
      c.enabled !== undefined ? (c.enabled ? 1 : 0) : existing.enabled,
      existing.id,
    );
    return toDto(findChannel(existing.id)!);
  });

  app.delete<{ Params: { id: string } }>('/api/notifications/channels/:id', writer, async (request, reply) => {
    const info = db.prepare('DELETE FROM notification_channels WHERE id = ?').run(Number(request.params.id));
    if (info.changes === 0) return reply.code(404).send({ error: 'Canal introuvable' });
    return reply.code(204).send();
  });

  // Envoie un message de test au canal
  app.post<{ Params: { id: string } }>('/api/notifications/channels/:id/test', writer, async (request, reply) => {
    const row = findChannel(Number(request.params.id));
    if (!row) return reply.code(404).send({ error: 'Canal introuvable' });
    try {
      await sendTest(row.target);
      return { ok: true };
    } catch (err) {
      return reply.code(502).send({ error: `Envoi impossible : ${(err as Error).message}` });
    }
  });
}
