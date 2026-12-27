import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import { config } from './config.js';
import { authRoutes } from './routes/auth.js';
import { cameraRoutes } from './routes/cameras.js';
import { onvifRoutes } from './routes/onvif.js';
import { recordingRoutes } from './routes/recordings.js';
import { streamRoutes } from './routes/streams.js';
import { detectionRoutes } from './routes/detections.js';
import { notificationRoutes } from './routes/notifications.js';
import { aiRoutes } from './routes/ai.js';
import { userRoutes } from './routes/users.js';
import { feedbackRoutes } from './routes/feedback.js';
import { liveRoutes } from './routes/live.js';
import { diagnosticsRoutes } from './routes/diagnostics.js';
import { storageRoutes } from './routes/storage.js';
import { ptzRoutes } from './routes/ptz.js';
import websocket from '@fastify/websocket';

export async function buildApp() {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? 'info' },
    disableRequestLogging: true,
    // Derrière nginx (même machine), l'adresse réelle du visiteur est dans X-Forwarded-For
    trustProxy: config.trustProxy,
  });

  // Flux HLS, détections et commandes PTZ très fréquents : on ne journalise que les erreurs pour ces routes
  const NOISY_ROUTE = /^\/api\/(streams\/|detections\/live|cameras\/\d+\/ptz\/(move|stop))/;
  app.addHook('onResponse', async (req, reply) => {
    if (NOISY_ROUTE.test(req.url) && reply.statusCode < 400) return;
    req.log.info(
      { method: req.method, url: req.url, statusCode: reply.statusCode, responseTime: Math.round(reply.elapsedTime) },
      'request completed',
    );
  });

  await app.register(cors, { origin: config.corsOrigin, credentials: true });
  await app.register(cookie);
  await app.register(websocket);
  await app.register(jwt, {
    secret: config.jwtSecret,
    cookie: { cookieName: 'vigicore_token', signed: false },
  });

  app.get('/api/health', async () => ({ status: 'ok' }));

  await app.register(authRoutes);
  await app.register(cameraRoutes);
  await app.register(onvifRoutes);
  await app.register(streamRoutes);
  await app.register(recordingRoutes);
  await app.register(detectionRoutes);
  await app.register(notificationRoutes);
  await app.register(aiRoutes);
  await app.register(userRoutes);
  await app.register(feedbackRoutes);
  await app.register(liveRoutes);
  await app.register(diagnosticsRoutes);
  await app.register(storageRoutes);
  await app.register(ptzRoutes);

  return app;
}
