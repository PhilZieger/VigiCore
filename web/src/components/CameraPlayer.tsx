import { useEffect, useRef, useState, type ReactNode } from 'react';
import Hls from 'hls.js';
import type { Detection, DetectionFrame } from '../api';

interface Props {
  cameraId: number;
  name: string;
  // Reçoit le ratio largeur/hauteur réel du flux (pour adapter la case)
  onVideoSize?: (ratio: number) => void;
  // Historique des détections (absent si la reconnaissance est désactivée)
  frames?: DetectionFrame[];
  // Boutons supplémentaires dans la barre du son
  controls?: ReactNode;
}

interface AudioPrefs {
  muted: boolean;
  volume: number;
}

// Préférences audio mémorisées par caméra (muet par défaut : le navigateur bloque l'autoplay avec son)
const audioKey = (cameraId: number) => `vigicore-audio-${cameraId}`;

// Décalage des boîtes (ms), réglable par caméra : positif = boîtes prises sur une image plus récente
const boxOffsetKey = (cameraId: number) => `vigicore-box-offset-${cameraId}`;

function loadBoxOffset(cameraId: number): number {
  const value = Number(localStorage.getItem(boxOffsetKey(cameraId)));
  return Number.isFinite(value) ? Math.min(1500, Math.max(-500, value)) : 0;
}

function loadAudio(cameraId: number): AudioPrefs {
  try {
    const raw = localStorage.getItem(audioKey(cameraId));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AudioPrefs>;
      return {
        muted: parsed.muted ?? true,
        volume: typeof parsed.volume === 'number' ? parsed.volume : 1,
      };
    }
  } catch {
    // Préférences corrompues : on repart des valeurs par défaut
  }
  return { muted: true, volume: 1 };
}

// Codecs proposés à go2rtc : il ne renvoie que ceux que la caméra fournit, et le navigateur ne garde que ceux qu'il sait lire
// H.265 (hvc1/hev1) : lu par Chrome/Edge/Safari selon le matériel ; sinon repli automatique sur HLS
const MSE_CODECS = [
  'avc1.640029', 'avc1.64002A', 'avc1.640033', 'avc1.42E01E',
  'hvc1.1.6.L93.B0', 'hvc1.1.6.L120.B0', 'hvc1.1.6.L123.B0', 'hvc1.1.6.L150.B0',
  'hev1.1.6.L93.B0', 'hev1.1.6.L120.B0', 'hev1.1.6.L123.B0', 'hev1.1.6.L150.B0',
  'mp4a.40.2', 'opus',
];

// Caméras pour lesquelles le direct a échoué cette session : on reste sur HLS
const mseFailed = new Map<number, number>();
// Repli HLS temporaire (20 s) : une caméra lente à démarrer ne doit pas figer le lecteur en HLS pour toute la session
const MSE_RETRY_MS = 20_000;
const NO_DETECTIONS: Detection[] = [];
const mseBlocked = (cameraId: number) => Date.now() - (mseFailed.get(cameraId) ?? -Infinity) < MSE_RETRY_MS;

// Envoie un événement du lecteur au serveur (journal live-N.log). Silencieux en cas d'échec réseau.
function clientLog(cameraId: number, message: string) {
  fetch(`/api/live/${cameraId}/client-log`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }),
    keepalive: true,
  }).catch(() => undefined);
}


function supportedMseCodecs(): string {
  if (typeof MediaSource === 'undefined') return '';
  const isVideo = (codec: string) => /^(avc1|hvc1|hev1)/.test(codec);
  const supported = MSE_CODECS.filter((codec) => {
    const kind = isVideo(codec) ? 'video' : 'audio';
    return MediaSource.isTypeSupported(`${kind}/mp4; codecs="${codec}"`);
  });
  // Au moins une piste vidéo doit être lisible, sinon le direct n'est pas possible
  return supported.some(isVideo) ? supported.join(',') : '';
}

// Lecture directe via go2rtc (WebSocket + MSE) : faible latence. Renvoie la fonction d'arrêt ; onFail si le direct échoue
function startMse(
  video: HTMLVideoElement,
  cameraId: number,
  onFail: () => void,
  onResync: () => void,
  onLive: () => void,
): () => void {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${window.location.host}/api/live/${cameraId}/ws`);
  ws.binaryType = 'arraybuffer';
  const ms = new MediaSource();
  const objectUrl = URL.createObjectURL(ms);
  const queue: ArrayBuffer[] = [];
  let mime: string | null = null;
  let sb: SourceBuffer | null = null;
  let finished = false;
  let openTimer: number | undefined;
  let lastSync = 0;
  // Écart le plus faible constaté entre l'horloge et la dernière image reçue (= flux à l'heure)
  let minOffset = Infinity;
  let lateSince = 0;

  const cleanup = () => {
    window.clearTimeout(openTimer);
    ws.onclose = null;
    ws.onerror = null;
    ws.onmessage = null;
    ws.close();
    if (video.src === objectUrl) {
      video.removeAttribute('src');
      video.load();
    }
    video.playbackRate = 1;
    URL.revokeObjectURL(objectUrl);
  };
  const fail = (reason: string) => {
    if (finished) return;
    finished = true;
    clientLog(cameraId, `MSE échec : ${reason}`);
    cleanup();
    onFail();
  };
  // Reprise au direct (retard côté client ou coupure serveur) : pas un échec, on rouvre simplement le flux
  const resync = (reason: string) => {
    if (finished) return;
    finished = true;
    clientLog(cameraId, `MSE reprise : ${reason}`);
    cleanup();
    onResync();
  };
  // Au-delà de cette file, le lecteur a pris du retard : on repart du direct
  const MAX_QUEUE = 240;

  // Ajoute les trames en file ; garde ~8 s de tampon derrière le direct pour éviter une croissance mémoire
  const pump = () => {
    if (!sb || sb.updating) return;
    const buffered = video.buffered;
    if (buffered.length && video.currentTime - buffered.start(0) > 8) {
      sb.remove(0, video.currentTime - 4);
      return;
    }
    const chunk = queue.shift();
    if (!chunk) return;
    try {
      sb.appendBuffer(chunk);
      if (openTimer !== undefined) {
        window.clearTimeout(openTimer);
        openTimer = undefined;
        onLive();
      }
    } catch {
      queue.unshift(chunk);
      if (buffered.length) sb.remove(buffered.start(0), Math.max(buffered.start(0), video.currentTime - 2));
    }
  };

  const openSource = () => {
    if (sb || !mime || ms.readyState !== 'open') return;
    try {
      sb = ms.addSourceBuffer(mime);
    } catch (err) {
      fail(`addSourceBuffer (${mime}) : ${(err as Error).message}`);
      return;
    }
    sb.addEventListener('updateend', pump);
    pump();
    video.play().catch(() => undefined);
  };

  ms.addEventListener('sourceopen', openSource);
  video.src = objectUrl;
  openTimer = window.setTimeout(() => fail('aucune image après 8 s'), 8_000);

  // Appelé à chaque trame reçue et non par un minuteur : le navigateur ralentit les minuteurs d'une page cachée
  const sync = () => {
    const now = Date.now();
    const buffered = video.buffered;
    if (finished || now - lastSync < 500 || !sb || !buffered.length) return;
    lastSync = now;
    const end = buffered.end(buffered.length - 1);

    // Les images elles-mêmes arrivent de plus en plus tard (réseau, serveur, file) : on rouvre le flux
    const offset = now / 1000 - end;
    minOffset = Math.min(minOffset, offset);
    if (offset - minOffset <= 3) lateSince = 0;
    else if (!lateSince) lateSince = now;
    else if (now - lateSince > 4_000) {
      resync(`retard accumulé de ${(offset - minOffset).toFixed(1)} s`);
      return;
    }

    // Reste proche du direct sans gel : accélération douce (hystérésis), saut uniquement pour un vrai décalage.
    // Chaque saut de position vide le tampon et provoque un arrêt visible de l'image.
    const lag = end - video.currentTime;
    if (lag > 2.5) {
      video.currentTime = end - 0.5;
      video.playbackRate = 1;
    } else if (lag > 0.8) {
      video.playbackRate = 1.1;
    } else if (lag < 0.4) {
      video.playbackRate = 1;
    }
  };

  ws.onmessage = (event) => {
    if (typeof event.data === 'string') {
      const msg = JSON.parse(event.data) as { type: string; value?: string };
      if (msg.type === 'mse' && msg.value) {
        mime = msg.value;
        clientLog(cameraId, `MSE codec négocié : ${msg.value}`);
        openSource();
      } else if (msg.type === 'error') {
        fail(`go2rtc : ${msg.value ?? 'erreur inconnue'}`);
      }
      return;
    }
    queue.push(event.data as ArrayBuffer);
    if (queue.length > MAX_QUEUE) {
      resync('file pleine');
      return;
    }
    pump();
    sync();
  };
  ws.onerror = () => fail('erreur WebSocket');
  ws.onclose = (event) =>
    event.code === 1013 ? resync('retard client') : fail(`WebSocket fermé (code ${event.code}${event.reason ? `, ${event.reason}` : ''})`);
  ws.onopen = () => {
    clientLog(cameraId, `MSE WebSocket ouvert, codecs proposés : ${supportedMseCodecs() || 'aucun'}`);
    ws.send(JSON.stringify({ type: 'mse', value: supportedMseCodecs() }));
  };

  return () => {
    if (finished) return;
    finished = true;
    cleanup();
  };
}

// Lecteur HLS d'une caméra ; relance automatiquement le flux en cas d'échec
export default function CameraPlayer({ cameraId, name, onVideoSize, frames, controls }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const framesRef = useRef(frames);
  const [status, setStatus] = useState<'loading' | 'live' | 'error'>('loading');
  const [audio, setAudio] = useState<AudioPrefs>(() => loadAudio(cameraId));
  const [videoAspect, setVideoAspect] = useState(16 / 9);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [shown, setShown] = useState<Detection[]>([]);
  const [boxOffset, setBoxOffset] = useState(() => loadBoxOffset(cameraId));
  const boxOffsetRef = useRef(boxOffset);

  useEffect(() => {
    framesRef.current = frames;
  }, [frames]);

  useEffect(() => {
    boxOffsetRef.current = boxOffset;
    localStorage.setItem(boxOffsetKey(cameraId), String(boxOffset));
  }, [boxOffset, cameraId]);

  // Les boîtes suivent l'image réellement affichée : on prend la trame capturée à (maintenant - retard HLS)
  useEffect(() => {
    const timer = window.setInterval(() => {
      const list = framesRef.current;
      if (!list?.length) {
        setShown((prev) => (prev.length ? NO_DETECTIONS : prev));
        return;
      }
      // Heure réelle de l'image affichée (via program_date_time), sinon estimation par la latence
      const playing = hlsRef.current?.playingDate?.getTime();
      const base = playing ?? Date.now() - (hlsRef.current?.latency ?? 0) * 1000;
      const target = base + boxOffsetRef.current;
      let pick: Detection[] = NO_DETECTIONS;
      for (const f of list) {
        if (f.at <= target) pick = f.detections;
        else break;
      }
      // Même référence = pas de nouveau rendu (évite 10 redessins par seconde sans changement)
      setShown((prev) => (prev === pick ? prev : pick));
    }, 100);
    return () => window.clearInterval(timer);
  }, []);

  // Taille du cadre : nécessaire pour placer l'overlay sur la zone réellement vidéo
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) =>
      setBox({ w: entry!.contentRect.width, h: entry!.contentRect.height }),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Zone affichée après object-contain (bandes noires exclues)
  const fit = (() => {
    if (!box.w || !box.h) return null;
    if (box.w / box.h > videoAspect) {
      const w = box.h * videoAspect;
      return { left: (box.w - w) / 2, top: 0, width: w, height: box.h };
    }
    const h = box.w / videoAspect;
    return { left: 0, top: (box.h - h) / 2, width: box.w, height: h };
  })();

  useEffect(() => {
    setAudio(loadAudio(cameraId));
  }, [cameraId]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = audio.muted;
    video.volume = audio.volume;
    try {
      localStorage.setItem(audioKey(cameraId), JSON.stringify(audio));
    } catch {
      // Stockage indisponible : le réglage vaut pour la session seulement
    }
  }, [audio, cameraId]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const src = `/api/streams/${cameraId}/index.m3u8`;
    let retryTimer: number | undefined;
    let attempt = 0;
    let hls: Hls | null = null;
    let stopMse: (() => void) | null = null;
    // Direct (MSE) par défaut ; repli HLS si go2rtc ou le codec ne le permet pas
    const canMse = typeof MediaSource !== 'undefined' && supportedMseCodecs() !== '';
    let useMse = canMse && !mseBlocked(cameraId);
    let mseTimer: number | undefined;
    let mseRetries = 0;
    let mseLiveSince = 0;

    const stopPlayers = () => {
      window.clearTimeout(retryTimer);
      window.clearTimeout(mseTimer);
      stopMse?.();
      stopMse = null;
      hls?.destroy();
      hls = null;
      hlsRef.current = null;
      if (video.getAttribute('src') === src) {
        video.removeAttribute('src');
        video.load();
      }
    };
    const retryMse = () => {
      stopPlayers();
      useMse = true;
      start();
    };
    // Le HLS a plusieurs secondes de retard : on retente le direct (30 s, 1 min, 2 min, puis toutes les 5 min)
    const fallBackToHls = () => {
      mseFailed.set(cameraId, Date.now());
      useMse = false;
      if (mseLiveSince && Date.now() - mseLiveSince > 60_000) mseRetries = 0;
      // Direct jamais obtenu (codec illisible) : 3 essais suffisent, pour ne pas couper l'image sans fin
      if (!mseLiveSince && mseRetries >= 3) return;
      window.clearTimeout(mseTimer);
      mseTimer = window.setTimeout(retryMse, Math.min(300_000, 30_000 * 2 ** mseRetries));
      mseRetries++;
    };

    const start = () => {
      setStatus('loading');
      if (useMse) {
        stopMse = startMse(
          video,
          cameraId,
          () => {
            stopMse = null;
            fallBackToHls();
            clientLog(cameraId, 'Repli sur HLS (direct indisponible, nouvel essai plus tard)');
            start();
          },
          () => {
            stopMse = null;
            start();
          },
          () => {
            mseLiveSince = Date.now();
          },
        );
        video.addEventListener('playing', () => setStatus('live'), { once: true });
        return;
      }
      if (Hls.isSupported()) {
        // Marge de 2 segments (4 s) : retard réduit, le lecteur reste assez loin du bord pour éviter les gels
        hls = new Hls({ lowLatencyMode: false, liveSyncDurationCount: 2, liveMaxLatencyDurationCount: 4 });
        hlsRef.current = hls;
        hls.loadSource(src);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          attempt = 0;
          // Le passage en « direct » se fait à l'événement playing (première image réelle)
          video.play().catch(() => undefined);
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal) return;
          clientLog(cameraId, `HLS erreur fatale : type=${data.type}, détail=${data.details}${data.reason ? `, raison=${data.reason}` : ''}`);
          setStatus('error');
          hls?.destroy();
          hls = null;
          hlsRef.current = null;
          // Reprise rapide (2 s, 4 s, ... 30 s) : le flux revient vite après un démarrage à froid
          retryTimer = window.setTimeout(start, Math.min(30_000, 2_000 * 2 ** attempt));
          attempt++;
        });
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = src;
        video.addEventListener('loadedmetadata', () => setStatus('live'), { once: true });
      } else {
        setStatus('error');
      }
    };

    // Le navigateur refuse de démarrer une vidéo avec le son tant qu'on n'a pas cliqué dans la page
    // (après un rechargement par exemple) : on démarre alors en muet pour toujours avoir l'image
    const ensurePlaying = () => {
      if (!video.paused) return;
      video.play().catch((err: Error) => {
        if (err.name !== 'NotAllowedError' || video.muted) return;
        clientLog(cameraId, 'Lecture avec son refusée par le navigateur : démarrage en muet');
        video.muted = true;
        setAudio((a) => ({ ...a, muted: true }));
        video.play().catch(() => undefined);
      });
    };
    video.addEventListener('canplay', ensurePlaying);

    // Page cachée : sans le son, on coupe le flux pour repartir du direct au retour, sans retard accumulé
    let suspended = false;
    let hideTimer: number | undefined;
    const onVisibility = () => {
      window.clearTimeout(hideTimer);
      if (document.hidden) {
        // Délai : un aller-retour rapide entre onglets ne recharge pas la caméra
        hideTimer = window.setTimeout(() => {
          if (!video.muted && video.volume > 0) return;
          suspended = true;
          stopPlayers();
          setStatus('loading');
        }, 5_000);
      } else if (suspended) {
        suspended = false;
        useMse = canMse;
        start();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    start();
    // Direct mis de côté par un affichage précédent de la page : on le retente aussi
    if (canMse && !useMse) mseTimer = window.setTimeout(retryMse, MSE_RETRY_MS);
    onVisibility();
    const startCheck = window.setTimeout(() => {
      if (suspended || (!video.paused && video.getVideoPlaybackQuality().totalVideoFrames > 0)) return;
      clientLog(
        cameraId,
        `Image absente après 10 s : pause=${video.paused}, readyState=${video.readyState}, images=${video.getVideoPlaybackQuality().totalVideoFrames}, position=${video.currentTime.toFixed(1)}, erreur=${video.error?.message ?? 'aucune'}`,
      );
    }, 10_000);
    // Chien de garde : si la vidéo ne progresse plus (playlist figée, segment manquant), on relance le lecteur
    let lastTime = -1;
    let lastMove = Date.now();
    const watchdog = window.setInterval(() => {
      if (video.paused || video.readyState < 2) {
        lastMove = Date.now();
        return;
      }
      if (video.currentTime !== lastTime) {
        lastTime = video.currentTime;
        lastMove = Date.now();
        return;
      }
      if (Date.now() - lastMove > 8_000 && (hls || stopMse)) {
        lastMove = Date.now();
        clientLog(cameraId, `Lecture figée (${stopMse ? 'MSE' : 'HLS'}), relance du lecteur`);
        if (stopMse) {
          stopMse();
          stopMse = null;
          fallBackToHls();
        }
        hls?.destroy();
        hls = null;
        hlsRef.current = null;
        start();
      }
    }, 2_000);
    return () => {
      window.clearTimeout(retryTimer);
      window.clearTimeout(mseTimer);
      window.clearInterval(watchdog);
      window.clearTimeout(startCheck);
      window.clearTimeout(hideTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      video.removeEventListener('canplay', ensurePlaying);
      stopMse?.();
      hls?.destroy();
    };
  }, [cameraId]);

  return (
    <div ref={boxRef} className="group cam-frame relative h-full rounded-xl overflow-hidden bg-black border border-slate-800">
      <video
        ref={videoRef}
        autoPlay
        playsInline
        onResize={(e) => {
          const { videoWidth, videoHeight } = e.currentTarget;
          if (videoWidth && videoHeight) {
            setVideoAspect(videoWidth / videoHeight);
            onVideoSize?.(videoWidth / videoHeight);
          }
        }}
        onPlaying={() => setStatus('live')}
        className={`w-full h-full object-contain transition-opacity duration-500 ${
          status === 'live' ? 'opacity-100' : 'opacity-0'
        }`}
      />
      {frames && fit && (
        <div
          className="absolute pointer-events-none"
          style={{ left: fit.left, top: fit.top, width: fit.width, height: fit.height }}
        >
          {shown.map((d, i) => (
            <div
              key={`${d.label}-${i}`}
              className="absolute border-2 border-emerald-400"
              style={{
                left: `${d.x * 100}%`,
                top: `${d.y * 100}%`,
                width: `${d.w * 100}%`,
                height: `${d.h * 100}%`,
              }}
            >
              <span className="absolute -top-5 left-0 whitespace-nowrap bg-emerald-500 px-1 text-[10px] font-medium text-black">
                {d.label} {Math.round(d.score * 100)}%
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="absolute top-2 left-2 px-2 py-1 rounded-md bg-black/60 text-xs flex items-center gap-2">
        <span
          className={`w-2 h-2 rounded-full ${
            status === 'live' ? 'bg-red-500' : status === 'error' ? 'bg-amber-500' : 'bg-slate-500'
          }`}
        />
        {name}
      </div>
      <div
        className="absolute bottom-2 right-2 flex items-center gap-2 rounded-md bg-black/60 px-2 py-1 text-xs"
        onDoubleClick={(e) => e.stopPropagation()}
        // Sans cela, l'image zoomée capture le pointeur et le clic sur les boutons est perdu
        onPointerDown={(e) => e.stopPropagation()}
      >
        {controls}
        {frames && (
          <label className="hidden sm:flex items-center gap-1" title="Décale les boîtes IA pour compenser leur retard">
            <span>Boîtes {boxOffset} ms</span>
            <input
              type="range"
              min={-500}
              max={1500}
              step={50}
              value={boxOffset}
              onChange={(e) => setBoxOffset(Number(e.target.value))}
              className="w-20 accent-emerald-500"
              aria-label="Décalage des boîtes"
            />
          </label>
        )}
        <button
          onClick={() => setAudio((a) => ({ ...a, muted: !a.muted }))}
          className="w-6 h-6 rounded bg-slate-700 hover:bg-slate-600"
          title={audio.muted ? 'Activer le son' : 'Couper le son'}
        >
          {audio.muted || audio.volume === 0 ? '🔇' : '🔊'}
        </button>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={audio.volume}
          onChange={(e) => {
            const volume = Number(e.target.value);
            setAudio((a) => ({ ...a, volume, muted: volume === 0 ? true : false }));
          }}
          className="w-20 accent-sky-500 md:w-0 md:opacity-0 md:group-hover:w-20 md:group-hover:opacity-100 transition-all"
          title="Volume"
          aria-label="Volume"
        />
      </div>
      {status !== 'live' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-900">
          {status === 'error' ? (
            <>
              <span className="text-2xl text-amber-500 animate-pulse">⚠</span>
              <span className="text-sm text-slate-400">Flux indisponible, nouvelle tentative…</span>
            </>
          ) : (
            <>
              <div className="h-10 w-10 rounded-full border-4 border-slate-700 border-t-sky-500 animate-spin" />
              <span className="text-sm text-slate-400 animate-pulse">Connexion au flux…</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
