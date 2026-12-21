import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { authenticate, hashPassword, requireRole, verifyPassword, type Role } from '../lib/auth.js';

const roleSchema = z.enum(['admin', 'operator', 'viewer']);

const createSchema = z.object({
  username: z.string().min(3).max(64),
  password: z.string().min(8).max(256),
  role: roleSchema,
});

const updateSchema = z
  .object({
    role: roleSchema.optional(),
    password: z.string().min(8).max(256).optional(),
  })
  .refine((v) => v.role !== undefined || v.password !== undefined, { message: 'Rien à modifier' });

const passwordSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string().min(8).max(256),
});

interface UserListRow {
  id: number;
  username: string;
  role: Role;
  created_at: string;
}

const listUsers = () =>
  db
    .prepare('SELECT id, username, role, created_at FROM users ORDER BY id')
    .all() as UserListRow[];

const adminCount = () =>
  (db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get() as { n: number }).n;

export async function userRoutes(app: FastifyInstance) {
  const adminOnly = { preHandler: [authenticate, requireRole('admin')] };

  app.get('/api/users', adminOnly, async () => listUsers());

  app.post('/api/users', adminOnly, async (request, reply) => {
    const parsed = createSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Données invalides' });
    }
    const exists = db.prepare('SELECT 1 FROM users WHERE username = ?').get(parsed.data.username);
    if (exists) {
      return reply.code(409).send({ error: "Ce nom d'utilisateur existe déjà" });
    }
    const hash = await hashPassword(parsed.data.password);
    const info = db
      .prepare('INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)')
      .run(parsed.data.username, hash, parsed.data.role);
    return reply.code(201).send({
      id: Number(info.lastInsertRowid),
      username: parsed.data.username,
      role: parsed.data.role,
    });
  });

  app.patch<{ Params: { id: string } }>('/api/users/:id', adminOnly, async (request, reply) => {
    const id = Number(request.params.id);
    const parsed = updateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? 'Données invalides' });
    }
    const target = db.prepare('SELECT id, role FROM users WHERE id = ?').get(id) as
      | { id: number; role: Role }
      | undefined;
    if (!target) {
      return reply.code(404).send({ error: 'Utilisateur introuvable' });
    }

    const { role, password } = parsed.data;
    if (role !== undefined && role !== target.role) {
      if (id === request.user.id) {
        return reply.code(400).send({ error: 'Vous ne pouvez pas modifier votre propre rôle' });
      }
      if (target.role === 'admin' && role !== 'admin' && adminCount() <= 1) {
        return reply.code(400).send({ error: 'Impossible de retirer le rôle du dernier administrateur' });
      }
      db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
    }
    if (password !== undefined) {
      const hash = await hashPassword(password);
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, id);
    }
    return listUsers().find((u) => u.id === id);
  });

  app.delete<{ Params: { id: string } }>('/api/users/:id', adminOnly, async (request, reply) => {
    const id = Number(request.params.id);
    if (id === request.user.id) {
      return reply.code(400).send({ error: 'Vous ne pouvez pas supprimer votre propre compte' });
    }
    const target = db.prepare('SELECT role FROM users WHERE id = ?').get(id) as
      | { role: Role }
      | undefined;
    if (!target) {
      return reply.code(404).send({ error: 'Utilisateur introuvable' });
    }
    if (target.role === 'admin' && adminCount() <= 1) {
      return reply.code(400).send({ error: 'Impossible de supprimer le dernier administrateur' });
    }
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    return reply.code(204).send();
  });

  // Changement de son propre mot de passe (mot de passe actuel requis)
  app.patch('/api/auth/password', { preHandler: [authenticate] }, async (request, reply) => {
    const parsed = passwordSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Données invalides (8 caractères minimum)' });
    }
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(request.user.id) as
      | { password_hash: string }
      | undefined;
    if (!row || !(await verifyPassword(row.password_hash, parsed.data.currentPassword))) {
      return reply.code(400).send({ error: 'Mot de passe actuel incorrect' });
    }
    const hash = await hashPassword(parsed.data.newPassword);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, request.user.id);
    return { ok: true };
  });
}
