import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { Camera, MotionEvent, Recording } from '../api';
import { DAY_MS, formatHour, toDateInput } from '../lib/time';

// Couleurs des voies de la frise (classes complètes pour que Tailwind les génère)
const LANE_COLORS = ['bg-sky-500', 'bg-emerald-500', 'bg-amber-500', 'bg-fuchsia-500'];
// Niveaux de zoom (1× = 24 h visibles, 24× = 1 h visible)
const ZOOMS = [1, 2, 4, 8, 16, 24];

interface Props {
  day: string;
  onDayChange: (day: string) => void;
  cameras: Camera[];
  recordings: Recording[];
  motionEvents: MotionEvent[];
  dayStart: number;
  at: number | null;
  playing: boolean;
  onSeek: (time: number) => void;
  onPlayPause: () => void;
  onLive: () => void;
}

// Frise 24 h en bas de l'écran : une voie par caméra, cliquer ou glisser pour choisir l'heure
export default function PlaybackBar({
  day,
  onDayChange,
  cameras,
  recordings,
  motionEvents,
  dayStart,
  at,
  playing,
  onSeek,
  onPlayPause,
  onLive,
}: Props) {
  const live = at === null;
  const pct = (t: number) => ((t - dayStart) / DAY_MS) * 100;

  const timeFromPointer = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1);
    return Math.min(dayStart + ratio * DAY_MS, Date.now());
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    onSeek(timeFromPointer(e));
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (e.buttons === 1) onSeek(timeFromPointer(e));
  };

  // Zoom à la molette, centré sur le curseur ; la zone de la frise défile horizontalement
  const scrollRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef(1);
  const [zoom, setZoom] = useState(1);
  const pendingAnchor = useRef<{ ratio: number; px: number } | null>(null);
  zoomRef.current = zoom;
  // Pas des repères en minutes : plus on zoome, plus les horodatages sont précis
  const labelStepMin = zoom >= 24 ? 5 : zoom >= 16 ? 10 : zoom >= 8 ? 15 : zoom >= 4 ? 30 : zoom >= 2 ? 60 : 180;
  const labels = Array.from({ length: 1440 / labelStepMin + 1 }, (_, i) => i * labelStepMin);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && pendingAnchor.current) {
      const { ratio, px } = pendingAnchor.current;
      el.scrollLeft = ratio * el.scrollWidth - px;
      pendingAnchor.current = null;
    }
  }, [zoom]);

  // Boutons de zoom (écrans tactiles), centrés sur l'instant affiché
  const stepZoom = (direction: 1 | -1) => {
    const el = scrollRef.current;
    const next = ZOOMS[ZOOMS.indexOf(zoomRef.current) + direction];
    if (!el || next === undefined) return;
    const ratio = Math.min(Math.max(((at ?? Date.now()) - dayStart) / DAY_MS, 0), 1);
    pendingAnchor.current = { ratio, px: el.clientWidth / 2 };
    setZoom(next);
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      const idx = ZOOMS.findIndex((z) => z >= zoomRef.current);
      const base = idx === -1 ? ZOOMS.length - 1 : idx;
      const next = ZOOMS[Math.min(Math.max(base + (e.deltaY < 0 ? 1 : -1), 0), ZOOMS.length - 1)];
      if (next === undefined || next === zoomRef.current) return;
      const px = e.clientX - el.getBoundingClientRect().left;
      pendingAnchor.current = { ratio: (el.scrollLeft + px) / el.scrollWidth, px };
      setZoom(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  return (
    <div className="sticky bottom-0 z-10 rounded-2xl border border-slate-800 bg-slate-900/95 backdrop-blur p-3 space-y-2 shadow-xl">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <button
          onClick={onLive}
          className={`px-3 py-1.5 rounded-lg ${live ? 'bg-red-600' : 'bg-slate-800 hover:bg-slate-700'}`}
        >
          ● Direct
        </button>
        <button
          onClick={onPlayPause}
          disabled={live}
          className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40"
        >
          {playing ? '❚❚ Pause' : '▶ Lecture'}
        </button>
        <span className="font-mono text-slate-200 min-w-20">{at === null ? 'Direct' : formatHour(at)}</span>
        <input
          type="date"
          className="rounded-lg bg-slate-800 border border-slate-700 px-3 py-1.5"
          value={day}
          onChange={(e) => e.target.value && onDayChange(e.target.value)}
          max={toDateInput(new Date())}
        />
        <div className="ml-auto flex gap-1 md:hidden">
          <button onClick={() => stepZoom(-1)} className="h-9 w-9 rounded-lg bg-slate-800" aria-label="Dézoomer la frise">
            −
          </button>
          <button onClick={() => stepZoom(1)} className="h-9 w-9 rounded-lg bg-slate-800" aria-label="Zoomer la frise">
            +
          </button>
        </div>
        <span className="ml-auto hidden md:inline text-xs text-slate-500">Cliquez ou glissez sur la frise pour revoir un moment</span>
      </div>

      <div className="flex gap-3">
        <div className="w-16 md:w-28 shrink-0 space-y-1">
          {cameras.map((c) => (
            <div key={c.id} className="h-5 flex items-center text-xs text-slate-400 truncate">
              {c.name}
            </div>
          ))}
        </div>
        <div className="flex-1 min-w-0">
          <div ref={scrollRef} className="overflow-x-auto">
            <div style={{ width: `${zoom * 100}%`, minWidth: '100%' }}>
              <div
                className="relative select-none touch-none cursor-pointer space-y-1"
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
              >
                {cameras.map((c, lane) => (
                  <div key={c.id} className="relative h-5 rounded bg-slate-800">
                    {recordings
                      .filter((r) => r.cameraId === c.id)
                      .map((r) => {
                        const start = Math.max(Date.parse(r.startedAt), dayStart);
                        const end = Math.min(Date.parse(r.endedAt), dayStart + DAY_MS);
                        if (end <= start) return null;
                        return (
                          <div
                            key={r.id}
                            className={`absolute top-0.5 bottom-0.5 rounded-sm ${LANE_COLORS[lane % LANE_COLORS.length]} opacity-80`}
                            style={{ left: `${pct(start)}%`, width: `${Math.max(pct(end) - pct(start), 0.2)}%` }}
                          />
                        );
                      })}
                    {motionEvents
                      .filter((m) => m.cameraId === c.id)
                      .map((m) => {
                        const start = Math.max(Date.parse(m.startedAt), dayStart);
                        const end = Math.min(Date.parse(m.endedAt), dayStart + DAY_MS);
                        if (end < start) return null;
                        return (
                          <div
                            key={`m${m.id}`}
                            title={`Mouvement ${formatHour(start)} – ${formatHour(end)}`}
                            className="absolute bottom-0 h-1 rounded-sm bg-orange-400"
                            style={{ left: `${pct(start)}%`, width: `${Math.max(pct(end) - pct(start), 0.3)}%` }}
                          />
                        );
                      })}
                  </div>
                ))}
                {at !== null && (
                  <div
                    className="absolute top-0 bottom-0 w-0.5 bg-white pointer-events-none"
                    style={{ left: `${pct(at)}%` }}
                  />
                )}
              </div>
              <div className="relative h-4 mt-1 text-[10px] text-slate-500">
                {labels.map((m, i) => (
                  <span
                    key={m}
                    className={`absolute whitespace-nowrap ${i % 2 ? 'hidden md:inline' : ''} ${m === 1440 ? '-translate-x-full' : m === 0 ? '' : '-translate-x-1/2'}`}
                    style={{ left: `${(m / 1440) * 100}%` }}
                  >
                    {String(Math.floor(m / 60)).padStart(2, '0')}:{String(m % 60).padStart(2, '0')}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
