import type { FastifyReply, FastifyRequest } from 'fastify';
import argon2 from 'argon2';
import { db } from '../db/index.js';

export type Role = 'admin' | 'operator' | 'viewer';

export interface AuthUser {
  id: number;
  username: string;
  role: Role;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: { sub: number; username: string; role: Role };
    user: AuthUser;
  }
}

export const hashPassword = (password: string) => argon2.hash(password);

export const verifyPassword = (hash: string, password: string) =>
  argon2.verify(hash, password);

export async function authenticate(request: FastifyRequest, reply: FastifyReply) {
  try {
    await request.jwtVerify();
  } catch {
    return reply.code(401).send({ error: 'Non authentifié' });
  }
  // Rôle relu en base : un changement de rôle ou une suppression prend effet immédiatement
  const { sub } = request.user as unknown as { sub: number };
  const row = db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(sub) as
    | AuthUser
    | undefined;
  if (!row) {
    return reply.code(401).send({ error: 'Non authentifié' });
  }
  request.user = row;
}

export function requireRole(...roles: Role[]) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    if (!roles.includes(request.user.role)) {
      return reply.code(403).send({ error: 'Accès refusé' });
    }
  };
}
