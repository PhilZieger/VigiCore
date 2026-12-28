import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { authenticate, requireRole } from '../lib/auth.js';
import { ptzMove, ptzRun, ptzSession, ptzStop, type PtzCamera } from '../lib/ptz.js';

const axis = z.number().min(-1).max(1);
const moveInput = z.object({ pan: axis, tilt: axis, zoom: axis });
const presetInput = z.object({ name: z.string().trim().min(1).max(64) });

type IdParams = { Params: { id: string } };
type PresetParams = { Params: { id: string; token: string } };

function findPtzCamera(id: number): PtzCamera | null {
  const row = db
    .prepare('SELECT id, host, onvif_port, username, password, live_profile FROM cameras WHERE id = ?')
    .get(id) as
    | { id: number; host: string; onvif_port: number; username: string; password: string; live_profile: string | null }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    host: row.host,
    onvifPort: row.onvif_port,
    username: row.username,
    password: row.password,
    profile: row.live_profile,
  };
}

async function withCamera<T>(id: string, reply: FastifyReply, action: (camera: PtzCamera) => Promise<T>) {
  const camera = findPtzCamera(Number(id));
  if (!camera) return reply.code(404).send({ error: 'Caméra introuvable' });
  try {
    return (await action(camera)) ?? { ok: true };
  } catch (err) {
    reply.log.warn({ cameraId: camera.id, err }, 'Commande PTZ refusée');
    return reply.code(502).send({ error: `PTZ : ${(err as Error).message}` });
  }
}

export async function ptzRoutes(app: FastifyInstance) {
  // Les lecteurs seuls ne peuvent pas bouger les caméras
  const writer = { preHandler: [authenticate, requireRole('admin', 'operator')] };

  app.get<IdParams>('/api/cameras/:id/ptz', writer, (request, reply) =>
    withCamera(request.params.id, reply, async (camera) => {
      const session = await ptzSession(camera);
      return session
        ? { supported: true, ...session.caps }
        : { supported: false, panTilt: false, zoom: false, home: false };
    }),
  );

  app.post<IdParams>('/api/cameras/:id/ptz/move', writer, async (request, reply) => {
    const parsed = moveInput.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Données invalides' });
    return withCamera(request.params.id, reply, (camera) => ptzMove(camera, parsed.data));
  });

  app.post<IdParams>('/api/cameras/:id/ptz/stop', writer, (request, reply) =>
    withCamera(request.params.id, reply, ptzStop),
  );

  app.post<IdParams>('/api/cameras/:id/ptz/home', writer, (request, reply) =>
    withCamera(request.params.id, reply, (camera) =>
      ptzRun(camera, ({ cam, profileToken }) => cam.ptz.gotoHomePosition({ profileToken })),
    ),
  );

  app.get<IdParams>('/api/cameras/:id/ptz/presets', writer, (request, reply) =>
    withCamera(request.params.id, reply, (camera) =>
      ptzRun(camera, async ({ cam, profileToken }) => {
        const presets = await cam.ptz.getPresets({ profileToken });
        return presets.map((p) => ({ token: String(p.token), name: String(p.name ?? `Position ${p.token}`) }));
      }),
    ),
  );

  app.post<IdParams>('/api/cameras/:id/ptz/presets', writer, async (request, reply) => {
    const parsed = presetInput.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Nom de position invalide' });
    return withCamera(request.params.id, reply, (camera) =>
      ptzRun(camera, async ({ cam, profileToken }) => {
        await cam.ptz.setPreset({ profileToken, presetName: parsed.data.name });
      }),
    );
  });

  app.post<PresetParams>('/api/cameras/:id/ptz/presets/:token/goto', writer, (request, reply) =>
    withCamera(request.params.id, reply, (camera) =>
      ptzRun(camera, ({ cam, profileToken }) =>
        cam.ptz.gotoPreset({ profileToken, presetToken: request.params.token }),
      ),
    ),
  );

  app.delete<PresetParams>('/api/cameras/:id/ptz/presets/:token', writer, (request, reply) =>
    withCamera(request.params.id, reply, (camera) =>
      ptzRun(camera, ({ cam, profileToken }) =>
        cam.ptz.removePreset({ profileToken, presetToken: request.params.token }),
      ),
    ),
  );
}
