import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import { db } from '../db/index.js';
import { authenticate } from '../lib/auth.js';
import { go2rtcStreamName, isGo2rtcReady, registerCamera } from '../lib/go2rtc.js';
import { appendLog } from '../lib/logs.js';
import { createSpsFixer } from '../lib/sps.js';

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
      // Le navigateur envoie ses codecs dès l'ouverture, avant que go2rtc soit connecté : sans cette file,
      // la demande est perdue et le lecteur attend 8 s pour rien. L'écoute doit précéder tout `await`.
      let upstream: WebSocket | null = null;
      const pending: { data: WebSocket.RawData; isBinary: boolean }[] = [];
      socket.on('message', (data, isBinary) => {
        if (upstream?.readyState === WebSocket.OPEN) upstream.send(data, { binary: isBinary });
        else if (pending.length < 8) pending.push({ data, isBinary });
      });
      socket.on('close', () => {
        appendLog(logFile, `FERMETURE client après ${Math.round((Date.now() - started) / 1000)} s`);
        upstream?.close();
      });
      socket.on('error', (err) => {
        appendLog(logFile, `ERREUR client: ${err.message}`);
        upstream?.close();
      });

      const row = db.prepare('SELECT * FROM cameras WHERE id = ?').get(cameraId) as CameraRow | undefined;
      if (!row || !(await registerCamera(row)) || !isGo2rtcReady()) {
        appendLog(logFile, `REFUS direct indisponible (caméra trouvée=${!!row}, go2rtc prêt=${isGo2rtcReady()})`);
        socket.close(1011, 'Direct indisponible');
        return;
      }
      if (socket.readyState !== WebSocket.OPEN) return;
      appendLog(logFile, `OUVERTURE client=${request.ip} stream=${go2rtcStreamName(cameraId)}`);

      const source = new WebSocket(
        `ws://127.0.0.1:1984/api/ws?src=${encodeURIComponent(go2rtcStreamName(cameraId))}`,
      );
      upstream = source;
      source.on('open', () => {
        appendLog(logFile, 'go2rtc connecté');
        for (const { data, isBinary } of pending.splice(0)) source.send(data, { binary: isBinary });
      });
      // Client trop lent : une file d'attente s'accumule et le direct prend du retard. On coupe (1013) pour
      // que le navigateur se reconnecte au direct au lieu de lire un retard figé.
      const fixSps = createSpsFixer();
      source.on('message', (data, isBinary) => {
        if (socket.readyState !== WebSocket.OPEN) return;
        if (socket.bufferedAmount > MAX_BACKLOG_BYTES) {
          appendLog(logFile, `COUPURE retard client (tampon=${socket.bufferedAmount} o), reconnexion demandée`);
          socket.close(1013, 'Retard client');
          source.close();
          return;
        }
        socket.send(isBinary ? fixSps(data as Buffer) : data, { binary: isBinary });
      });
      source.on('close', (code) => {
        appendLog(logFile, `go2rtc fermé (code=${code}) après ${Math.round((Date.now() - started) / 1000)} s`);
        socket.close();
      });
      source.on('error', (err) => {
        appendLog(logFile, `ERREUR go2rtc: ${err.message}`);
        socket.close(1011, 'Erreur go2rtc');
      });
    },
  );
}
