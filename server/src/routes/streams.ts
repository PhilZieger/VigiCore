import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { db } from '../db/index.js';
import { authenticate } from '../lib/auth.js';
import { ensureStream, touchStream } from '../lib/streams.js';
import { rtspWithCredentials } from '../lib/onvif.js';
import { registerCamera } from '../lib/go2rtc.js';

interface CameraRow {
  id: number;
  rtsp_url: string | null;
  live_rtsp_url: string | null;
  username: string;
  password: string;
  enabled: number;
}

const CONTENT_TYPES: Record<string, string> = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
};

const FILE_NAME = /^[\w.-]+$/;

const waitForFile = async (file: string, timeoutMs: number) => {
  const deadline = Date.now() + timeoutMs;
  while (!fs.existsSync(file)) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return true;
};

export async function streamRoutes(app: FastifyInstance) {
  // Le lecteur HLS demande d'abord index.m3u8, puis les segments .ts
  app.get<{ Params: { id: string; file: string } }>(
    '/api/streams/:id/:file',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const cameraId = Number(request.params.id);
      const { file } = request.params;
      const ext = path.extname(file);

      if (!FILE_NAME.test(file) || !CONTENT_TYPES[ext]) {
        return reply.code(400).send({ error: 'Fichier de flux invalide' });
      }

      const row = db.prepare('SELECT * FROM cameras WHERE id = ?').get(cameraId) as
        | CameraRow
        | undefined;
      const liveUrl = row?.live_rtsp_url ?? row?.rtsp_url;
      if (!row || row.enabled !== 1 || !liveUrl) {
        return reply.code(404).send({ error: 'Flux indisponible pour cette caméra' });
      }

      const rtspUrl = rtspWithCredentials(liveUrl, row.username, row.password);
      await registerCamera(row);
      const dir = ensureStream(cameraId, rtspUrl);
      const target = path.join(dir, file);

      if (ext === '.m3u8') {
        const ready = await waitForFile(target, 10_000);
        if (!ready) return reply.code(503).send({ error: 'Le flux ne démarre pas' });
      }

      touchStream(cameraId);
      // Lecture complète puis fermeture immédiate : un descripteur ouvert empêche ffmpeg de renommer la playlist (Windows)
      const data = await fs.promises.readFile(target).catch(() => null);
      if (!data) return reply.code(404).send({ error: 'Segment introuvable' });

      reply.header('Cache-Control', 'no-cache');
      reply.type(CONTENT_TYPES[ext]!);
      return reply.send(data);
    },
  );
}
