import { buildApp } from './app.js';
import { config } from './config.js';
import { startRecorderService, stopRecorderService } from './lib/recorder.js';
import { startDetectorService, stopDetectorService } from './lib/detector.js';
import { stopAllStreams } from './lib/streams.js';
import { startGo2rtc, stopGo2rtc } from './lib/go2rtc.js';

const app = await buildApp();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void (async () => {
      await stopRecorderService();
      stopDetectorService();
      await stopAllStreams();
      await stopGo2rtc();
      process.exit(0);
    })();
  });
}

try {
  // go2rtc avant les services : ffmpeg et l'enregistreur doivent trouver les caméras déjà enregistrées
  await startGo2rtc();
  await app.listen({ port: config.port, host: config.host });

  startRecorderService();
  startDetectorService();
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
