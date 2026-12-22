import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { db } from '../db/index.js';
import { authenticate, requireRole } from '../lib/auth.js';
import { redact, tailLog } from '../lib/logs.js';

interface CameraRow {
  id: number;
  name: string;
  host: string;
  onvif_port: number;
  username: string;
  rtsp_url: string | null;
  live_rtsp_url: string | null;
  enabled: number;
}

// Rapport texte à envoyer au développeur : configuration des caméras (sans mot de passe) et derniers journaux
export async function diagnosticsRoutes(app: FastifyInstance) {
  app.get<{ Querystring: { cameraId?: string } }>(
    '/api/diagnostics',
    { preHandler: [authenticate, requireRole('admin')] },
    async (request, reply) => {
      const only = request.query.cameraId ? Number(request.query.cameraId) : null;
      const rows = db
        .prepare('SELECT * FROM cameras ORDER BY id')
        .all() as CameraRow[];
      const cams = only ? rows.filter((r) => r.id === only) : rows;

      const out: string[] = [];
      out.push('=== VigiCore - rapport de diagnostic ===');
      out.push(`Date: ${new Date().toISOString()}`);
      out.push(`Système: ${os.platform()} ${os.release()} (${os.arch()})`);
      out.push(`Processeur: ${os.cpus()[0]?.model ?? 'inconnu'} (${os.cpus().length} threads)`);
      out.push(`Mémoire: ${Math.round(os.totalmem() / 2 ** 30)} Go`);
      out.push(`Node: ${process.version}`);
      out.push('');

      const codecCache = path.join(config.dataDir, 'codec-cache.json');
      let codecs: Record<string, unknown> = {};
      try {
        codecs = JSON.parse(fs.readFileSync(codecCache, 'utf8'));
      } catch {
        // Pas encore de cache de codecs
      }

      for (const cam of cams) {
        out.push(`--- Caméra #${cam.id} : ${cam.name} ---`);
        out.push(`Hôte ONVIF: ${cam.host}:${cam.onvif_port}`);
        out.push(`Utilisateur: ${cam.username ? '(renseigné)' : '(vide)'}`);
        out.push(`URL flux principal: ${redact(cam.rtsp_url ?? '(aucune)')}`);
        out.push(`URL flux direct: ${redact(cam.live_rtsp_url ?? '(aucune)')}`);
        out.push(`Activée: ${cam.enabled === 1 ? 'oui' : 'non'}`);
        out.push(`Codec détecté (cache): ${JSON.stringify(codecs[String(cam.id)] ?? codecs[cam.name] ?? 'inconnu')}`);
        out.push('');
        for (const file of [`live-${cam.id}.log`, `stream-${cam.id}.log`, `recorder-${cam.id}.log`, `motion-${cam.id}.log`]) {
          const tail = tailLog(file, 150);
          out.push(`[${file}]`);
          out.push(tail ? redact(tail) : '(vide)');
          out.push('');
        }
      }

      out.push('[go2rtc.log]');
      out.push(redact(tailLog('go2rtc.log', 300)) || '(vide)');

      reply.type('text/plain; charset=utf-8');
      reply.header('Content-Disposition', 'attachment; filename="vigicore-diagnostic.txt"');
      return out.join('\n');
    },
  );
}
