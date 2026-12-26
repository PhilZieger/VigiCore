import { useEffect, useRef, useState } from 'react';
import { api, type BoxFrame, type Detection, type Recording } from '../api';

interface Props {
  name: string;
  recording: Recording | null;
  at: number;
  playing: boolean;
  // Reçoit le ratio largeur/hauteur réel du segment (pour adapter la case)
  onVideoSize?: (ratio: number) => void;
}

// Affichage des boîtes IA sur la lecture, mémorisé dans le navigateur
const BOXES_KEY = 'vigicore-playback-boxes';
// Une boîte n'est affichée que si sa trame est récente (évite de garder une boîte figée)
const BOX_MAX_AGE_MS = 1000;

// Son de la lecture (muet par défaut, comme le live), mémorisé dans le navigateur
const AUDIO_KEY = 'vigicore-playback-audio';

function loadAudio(): { muted: boolean; volume: number } {
  try {
    const parsed = JSON.parse(localStorage.getItem(AUDIO_KEY) ?? 'null');
    if (parsed && typeof parsed === 'object') {
      return {
        muted: parsed.muted ?? true,
        volume: typeof parsed.volume === 'number' ? parsed.volume : 1,
      };
    }
  } catch {
    // Valeur invalide : on garde les valeurs par défaut
  }
  return { muted: true, volume: 1 };
}

// Lecture d'un segment enregistré, calée sur l'heure choisie dans la frise
export default function RecordedPlayer({ name, recording, at, playing, onVideoSize }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const latest = useRef({ at, playing, recording });
  latest.current = { at, playing, recording };
  const [showBoxes, setShowBoxes] = useState(() => localStorage.getItem(BOXES_KEY) === '1');
  const [audio, setAudio] = useState(loadAudio);
  const [boxFrames, setBoxFrames] = useState<BoxFrame[]>([]);
  const [shown, setShown] = useState<Detection[]>([]);
  const [videoAspect, setVideoAspect] = useState(16 / 9);
  const [box, setBox] = useState({ w: 0, h: 0 });

  useEffect(() => {
    localStorage.setItem(BOXES_KEY, showBoxes ? '1' : '0');
  }, [showBoxes]);

  // Applique le son à chaque nouveau segment (la balise vidéo est recréée par key)
  useEffect(() => {
    localStorage.setItem(AUDIO_KEY, JSON.stringify(audio));
    const video = videoRef.current;
    if (!video) return;
    video.muted = audio.muted;
    video.volume = audio.volume;
  }, [audio, recording?.id]);

  // Chargement des boîtes du segment (seulement si l'affichage est activé)
  useEffect(() => {
    setBoxFrames([]);
    setShown([]);
    if (!showBoxes || !recording) return;
    let cancelled = false;
    api
      .recordingBoxes({
        cameraId: recording.cameraId,
        from: new Date(new Date(recording.startedAt).getTime() - BOX_MAX_AGE_MS).toISOString(),
        to: recording.endedAt,
      })
      .then((frames) => {
        if (!cancelled) setBoxFrames(frames);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [showBoxes, recording?.id]);

  // Boîtes synchronisées sur la position réelle de la vidéo
  useEffect(() => {
    if (!showBoxes || !recording) return;
    const startMs = new Date(recording.startedAt).getTime();
    const timer = window.setInterval(() => {
      const video = videoRef.current;
      if (!video || !boxFrames.length) {
        setShown((prev) => (prev.length ? [] : prev));
        return;
      }
      const now = startMs + video.currentTime * 1000;
      let pick: BoxFrame | undefined;
      for (const f of boxFrames) {
        if (f.at <= now) pick = f;
        else break;
      }
      setShown(pick && now - pick.at <= BOX_MAX_AGE_MS ? pick.detections : []);
    }, 100);
    return () => window.clearInterval(timer);
  }, [showBoxes, recording?.id, boxFrames]);

  // Taille du cadre pour placer les boîtes sur la zone vidéo réelle
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) =>
      setBox({ w: entry!.contentRect.width, h: entry!.contentRect.height }),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fit = (() => {
    if (!box.w || !box.h) return null;
    if (box.w / box.h > videoAspect) {
      const w = box.h * videoAspect;
      return { left: (box.w - w) / 2, top: 0, width: w, height: box.h };
    }
    const h = box.w / videoAspect;
    return { left: 0, top: (box.h - h) / 2, width: box.w, height: h };
  })();

  const offsetOf = (t: number, rec: Recording) => Math.max(0, (t - new Date(rec.startedAt).getTime()) / 1000);

  // Au chargement d'un nouveau segment, positionne la vidéo sur l'heure demandée
  const onLoaded = () => {
    const video = videoRef.current;
    const { at: time, playing: isPlaying, recording: rec } = latest.current;
    if (!video || !rec) return;
    video.currentTime = offsetOf(time, rec);
    if (isPlaying) video.play().catch(() => undefined);
  };

  // Corrige la dérive entre l'horloge de la frise et la vidéo
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !recording || video.readyState < 1) return;
    const target = offsetOf(at, recording);
    if (Math.abs(video.currentTime - target) > (playing ? 0.75 : 0.2)) video.currentTime = target;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, recording?.id, playing]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (playing) video.play().catch(() => undefined);
    else video.pause();
  }, [playing, recording?.id]);

  return (
    <div ref={boxRef} className="cam-frame relative h-full rounded-xl overflow-hidden bg-black border border-slate-800">
      {recording ? (
        <video
          key={recording.id}
          ref={videoRef}
          src={`/api/recordings/${recording.id}/file`}
          playsInline
          onLoadedMetadata={onLoaded}
          onResize={(e) => {
            const { videoWidth, videoHeight } = e.currentTarget;
            if (videoWidth && videoHeight) {
              setVideoAspect(videoWidth / videoHeight);
              onVideoSize?.(videoWidth / videoHeight);
            }
          }}
          className="w-full h-full object-contain"
        />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center text-sm text-slate-500">
          Aucun enregistrement à cette heure
        </div>
      )}
      {recording && showBoxes && fit && (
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
              <span className="absolute -top-5 left-0 whitespace-nowrap bg-emerald-400 text-black text-[10px] px-1 rounded-sm">
                {d.label} {Math.round(d.score * 100)}%
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="absolute top-2 left-2 px-2 py-1 rounded-md bg-black/60 text-xs flex items-center gap-2">
        <span className={`w-2 h-2 rounded-full ${recording ? 'bg-sky-400' : 'bg-slate-600'}`} />
        {name}
      </div>
      {recording && (
        <div className="absolute bottom-2 left-2 z-10 flex items-center gap-2 px-2 py-1 rounded-md bg-black/60 border border-slate-700 text-xs">
          <button
            type="button"
            onClick={() => setAudio((a) => ({ ...a, muted: !a.muted }))}
            title={audio.muted ? 'Activer le son' : 'Couper le son'}
            className="text-sm leading-none"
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
              setAudio({ volume, muted: volume === 0 });
            }}
            className="w-20 accent-sky-400"
            aria-label="Volume"
          />
        </div>
      )}
      {recording && (
        <button
          type="button"
          onClick={() => setShowBoxes((v) => !v)}
          className={`absolute bottom-2 right-2 z-10 px-2 py-1 rounded-md text-xs border ${
            showBoxes
              ? 'bg-emerald-500/30 border-emerald-400 text-emerald-200'
              : 'bg-black/60 border-slate-700 text-slate-300'
          }`}
        >
          Boîtes IA {showBoxes ? 'on' : 'off'}
        </button>
      )}
    </div>
  );
}
