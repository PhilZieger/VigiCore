import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import { db } from '../db/index.js';
import { authenticate } from '../lib/auth.js';
import { go2rtcStreamName, isGo2rtcReady, registerCamera } from '../lib/go2rtc.js';
import { appendLog } from '../lib/logs.js';

interface CameraRow {
  id: number;
  rtsp_url: string | null;
  live_rtsp_url: string | null;
  username: string;
  password: string;
  enabled: number;
}

// Au-delà de ce volume non envoyé, le client est considéré en retard (~4 Mo ≈ quelques secondes de vidéo)
const MAX_BACKLOG_BYTES = 4 * 1024 * 1024;

// Relais WebSocket vers go2rtc (fMP4 pour MSE). go2rtc n'est jamais exposé directement : tout passe par l'authentification.
export async function liveRoutes(app: FastifyInstance) {
  // Événements du lecteur navigateur (bascule MSE/HLS, erreurs) : écrits dans live-N.log avec le reste du diagnostic
  app.post<{ Params: { id: string }; Body: { message?: unknown } }>(
    '/api/live/:id/client-log',
    { preHandler: [authenticate] },
    async (request, reply) => {
      const cameraId = Number(request.params.id);
      const message = typeof request.body?.message === 'string' ? request.body.message.slice(0, 300) : '';
      if (!Number.isInteger(cameraId) || !message) return reply.code(400).send({ error: 'Message invalide' });
      appendLog(`live-${cameraId}.log`, `CLIENT ${message}`);
      return reply.code(204).send();
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/live/:id/ws',
    { websocket: true, preHandler: [authenticate] },
    async (socket, request) => {
      const cameraId = Number(request.params.id);
      const logFile = `live-${cameraId}.log`;
      const started = Date.now();
      const row = db.prepare('SELECT * FROM cameras WHERE id = ?').get(cameraId) as CameraRow | undefined;
      if (!row || !(await registerCamera(row)) || !isGo2rtcReady()) {
        appendLog(logFile, `REFUS direct indisponible (caméra trouvée=${!!row}, go2rtc prêt=${isGo2rtcReady()})`);
        socket.close(1011, 'Direct indisponible');
        return;
      }
      appendLog(logFile, `OUVERTURE client=${request.ip} stream=${go2rtcStreamName(cameraId)}`);

      const upstream = new WebSocket(
        `ws://127.0.0.1:1984/api/ws?src=${encodeURIComponent(go2rtcStreamName(cameraId))}`,
      );
      upstream.on('open', () => appendLog(logFile, 'go2rtc connecté'));
      // Messages du navigateur (codecs acceptés) : transmis tels quels à go2rtc
      socket.on('message', (data, isBinary) => {
        if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
      });
      // Client trop lent : une file d'attente s'accumule et le direct prend du retard. On coupe (1013) pour
      // que le navigateur se reconnecte au direct au lieu de lire un retard figé.
      upstream.on('message', (data, isBinary) => {
        if (socket.readyState !== WebSocket.OPEN) return;
        if (socket.bufferedAmount > MAX_BACKLOG_BYTES) {
          appendLog(logFile, `COUPURE retard client (tampon=${socket.bufferedAmount} o), reconnexion demandée`);
          socket.close(1013, 'Retard client');
          upstream.close();
          return;
        }
        socket.send(data, { binary: isBinary });
      });
      upstream.on('close', (code) => {
        appendLog(logFile, `go2rtc fermé (code=${code}) après ${Math.round((Date.now() - started) / 1000)} s`);
        socket.close();
      });
      upstream.on('error', (err) => {
        appendLog(logFile, `ERREUR go2rtc: ${err.message}`);
        socket.close(1011, 'Erreur go2rtc');
      });
      socket.on('close', () => {
        appendLog(logFile, `FERMETURE client après ${Math.round((Date.now() - started) / 1000)} s`);
        upstream.close();
      });
      socket.on('error', (err) => {
        appendLog(logFile, `ERREUR client: ${err.message}`);
        upstream.close();
      });
    },
  );
}
