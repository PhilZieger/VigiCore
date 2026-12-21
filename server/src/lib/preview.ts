import { spawn } from 'node:child_process';
import { config } from '../config.js';

const PREVIEW_TIMEOUT_MS = 15_000;

// Capture une seule image JPEG d'un flux RTSP (aperçu d'un profil)
export function captureFrame(rtspUrl: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      config.ffmpegPath,
      [
        '-hide_banner',
        '-loglevel', 'error',
        '-rtsp_transport', 'tcp',
        '-i', rtspUrl,
        '-frames:v', '1',
        '-vf', 'scale=640:-2',
        '-c:v', 'mjpeg',
        '-f', 'image2pipe',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );

    const chunks: Buffer[] = [];
    let stderr = '';
    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error('Délai dépassé pour l’aperçu'));
    }, PREVIEW_TIMEOUT_MS);

    proc.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      const image = Buffer.concat(chunks);
      if (image.length > 0) resolve(image);
      else reject(new Error(stderr.trim() || `ffmpeg a échoué (code ${code})`));
    });
  });
}
