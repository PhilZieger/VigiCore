import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const dataDir = process.env.VIGICORE_DATA_DIR ?? path.resolve(process.cwd(), 'data');

// Secret JWT : variable d'environnement si définie, sinon généré une fois puis gardé dans data/
function resolveJwtSecret(): string {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const file = path.join(dataDir, 'jwt-secret.txt');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  fs.mkdirSync(dataDir, { recursive: true });
  const secret = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  host: process.env.HOST ?? '0.0.0.0',
  // Proxys dont on croit l'en-tête X-Forwarded-For (adresses séparées par des virgules)
  trustProxy: process.env.TRUST_PROXY ?? 'loopback',
  dataDir,
  dbPath: path.join(dataDir, 'vigicore.db'),
  jwtSecret: resolveJwtSecret(),
  corsOrigin: process.env.CORS_ORIGIN ?? 'http://localhost:5173',
  ffmpegPath: process.env.FFMPEG_PATH ?? 'ffmpeg',
  // Binaire go2rtc téléchargé dans server/bin (voir README)
  go2rtcPath:
    process.env.GO2RTC_PATH ??
    path.resolve(process.cwd(), 'bin', process.platform === 'win32' ? 'go2rtc.exe' : 'go2rtc'),
  // Relais public qui transmet les retours à Discord (le webhook reste côté relais, jamais dans ce code)
  feedbackRelayUrl: process.env.FEEDBACK_RELAY_URL ?? 'https://feedback.industriegaming.fr/api/feedback',
};
