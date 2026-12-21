import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../db/index.js';
import { authenticate, requireRole } from '../lib/auth.js';
import { discoverDevices, probeDevice, type ProbeTarget } from '../lib/onvif.js';

const probeInput = z.object({
  host: z.string().min(1).max(255),
  onvifPort: z.number().int().min(1).max(65535).default(80),
  username: z.string().max(100).default(''),
  password: z.string().max(256).default(''),
});

export async function onvifRoutes(app: FastifyInstance) {
  const writer = { preHandler: [authenticate, requireRole('admin', 'operator')] };

  app.post('/api/onvif/discover', writer, async () => {
    const devices = await discoverDevices(5000);
    const known = new Set(
      (db.prepare('SELECT host FROM cameras').all() as { host: string }[]).map((r) => r.host),
    );
    return devices.map((d) => ({ ...d, alreadyAdded: known.has(d.host) }));
  });

  app.post('/api/onvif/probe', writer, async (request, reply) => {
    const parsed = probeInput.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Données invalides', details: parsed.error.issues });
    }
    const target: ProbeTarget = {
      host: parsed.data.host,
      onvifPort: parsed.data.onvifPort,
      username: parsed.data.username,
      password: parsed.data.password,
    };
    try {
      const result = await probeDevice(target);
      return {
        manufacturer: result.manufacturer,
        model: result.model,
        firmware: result.firmware,
        serial: result.serial,
        rtspUrl: result.rtspUrl,
        profiles: result.profiles,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      request.log.warn({ err: message }, 'Échec du test ONVIF');
      return reply.code(502).send({
        error: `Impossible de contacter la caméra : ${message}`,
      });
    }
  });
}
