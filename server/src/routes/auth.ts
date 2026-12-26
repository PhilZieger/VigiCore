import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { hashPassword, verifyPassword, authenticate } from '../lib/auth.js';
import { registerAttempt, registerSuccess } from '../lib/loginLimiter.js';

const credentialsSchema = z.object({
  username: z.string().min(3).max(64),
  password: z.string().min(8).max(256),
});

interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  role: 'admin' | 'operator' | 'viewer';
}

const userCount = () =>
  (db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;

export async function authRoutes(app: FastifyInstance) {
  // Création du premier compte administrateur (uniquement si aucun utilisateur n'existe)
  app.post('/api/auth/setup', async (request, reply) => {
    if (userCount() > 0) {
      return reply.code(409).send({ error: 'Déjà configuré' });
    }
    const parsed = credentialsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Données invalides' });
    }
    const hash = await hashPassword(parsed.data.password);
    const info = db
      .prepare('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)')
      .run(parsed.data.username, hash, 'admin');
    return reply.code(201).send({ id: info.lastInsertRowid, username: parsed.data.username, role: 'admin' });
  });

  app.get('/api/auth/status', async () => ({ configured: userCount() > 0 }));

  app.post('/api/auth/login', async (request, reply) => {
    const parsed = credentialsSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Données invalides' });
    }
    const attempt = registerAttempt(request.ip, parsed.data.username);
    if ('retryAfterMs' in attempt) {
      const minutes = Math.ceil(attempt.retryAfterMs / 60_000);
      return reply
        .code(429)
        .header('Retry-After', Math.ceil(attempt.retryAfterMs / 1000))
        .send({ error: `Trop d'essais. Réessaie dans ${minutes} minute${minutes > 1 ? 's' : ''}.` });
    }
    const user = db
      .prepare('SELECT id, username, password_hash, role FROM users WHERE username = ?')
      .get(parsed.data.username) as UserRow | undefined;

    const valid = user && (await verifyPassword(user.password_hash, parsed.data.password));
    if (!user || !valid) {
      request.log.warn({ ip: request.ip, restants: attempt.remaining }, 'connexion refusée');
      const { remaining } = attempt;
      const hint =
        remaining > 0
          ? ` (${remaining} essai${remaining > 1 ? 's' : ''} restant${remaining > 1 ? 's' : ''})`
          : '. Connexion bloquée 15 minutes.';
      return reply.code(401).send({ error: `Identifiants incorrects${hint}` });
    }
    registerSuccess(request.ip, parsed.data.username);

    const token = app.jwt.sign({ sub: user.id, username: user.username, role: user.role }, { expiresIn: '12h' });
    reply.setCookie('vigicore_token', token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 60 * 60 * 12,
    });
    return { id: user.id, username: user.username, role: user.role };
  });

  app.post('/api/auth/logout', async (_request, reply) => {
    reply.clearCookie('vigicore_token', { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: [authenticate] }, async (request) => request.user);
}
