import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { api, ApiError, type Camera, type DetectionFrame, type MotionEvent, type Recording } from '../api';
import CameraPlayer from '../components/CameraPlayer';
import RecordedPlayer from '../components/RecordedPlayer';
import PlaybackBar from '../components/PlaybackBar';
import ZoomPan from '../components/ZoomPan';
import PtzPanel from '../components/PtzPanel';
import { usePtz } from '../lib/usePtz';
import { DAY_MS, dayStartOf, toDateInput } from '../lib/time';

interface Span {
  w: number;
  h: number;
}
interface Layout {
  order: number[];
  spans: Record<string, Span>;
  // true = la case prend le format réel de la caméra (hauteur calculée)
  fit: Record<string, boolean>;
  // 2 = hauteurs proportionnelles à la largeur de l'écran
  version?: number;
}

const LAYOUT_KEY = 'vigicore.liveLayout';
const COLUMNS = 4;
const MAX_H = 3;
// Hauteur max d'une case en mode format caméra (en lignes)
const MAX_FIT_H = 6;
// Espacement de la grille (gap-4 = 16px)
const GAP_PX = 16;

// Hauteur d'une ligne, proportionnelle à la largeur : une case 2×2 reste en 16:9 sur tous les écrans
const rowHeight = (gridWidth: number) => {
  if (!gridWidth) return 240;
  const tileW = ((gridWidth - GAP_PX * (COLUMNS - 1)) / COLUMNS) * 2 + GAP_PX;
  return Math.max(90, ((tileW * 9) / 16 - GAP_PX) / 2);
};
const PRESETS: Record<'S' | 'M' | 'L', Span> = {
  S: { w: 1, h: 1 },
  M: { w: 2, h: 2 },
  L: { w: 4, h: 2 },
};
// Une tuile sans taille choisie prend la taille M
const DEFAULT_SPAN = PRESETS.M;
// Tolérance pour le segment en cours d'écriture (son endedAt est mis à jour à l'indexation)
const LIVE_EDGE_MS = 60_000;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function readLayout(): Layout {
  try {
    const parsed = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? '');
    const spans: Record<string, Span> = parsed.spans ?? {};
    // Ancienne disposition : les hauteurs étaient réglées pour un écran précis, on les ramène à la largeur
    if (parsed.version !== 2) {
      for (const span of Object.values(spans)) span.h = Math.min(span.h, span.w);
    }
    return {
      order: Array.isArray(parsed.order) ? parsed.order : [],
      spans,
      fit: parsed.fit ?? {},
    };
  } catch {
    return { order: [], spans: {}, fit: {} };
  }
}

// Segment enregistré d'une caméra qui couvre l'instant t
function segmentAt(recordings: Recording[], cameraId: number, t: number): Recording | null {
  let best: Recording | null = null;
  for (const r of recordings) {
    if (r.cameraId !== cameraId) continue;
    const start = Date.parse(r.startedAt);
    if (start > t) continue;
    if (!best || start > Date.parse(best.startedAt)) best = r;
  }
  if (!best) return null;
  return t <= Date.parse(best.endedAt) + LIVE_EDGE_MS ? best : null;
}

// Vue live en grille organisable, avec relecture synchronisée des enregistrements
export default function Live() {
  const [cameras, setCameras] = useState<Camera[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [layout, setLayout] = useState<Layout>(readLayout);
  const [day, setDay] = useState(() => toDateInput(new Date()));
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [motionEvents, setMotionEvents] = useState<MotionEvent[]>([]);
  // null = direct, sinon instant (ms) de la relecture
  const [at, setAt] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const gridRef = useRef<HTMLDivElement>(null);
  // Position de départ du pointeur et taille de la tuile au début d'une action
  const pointerStart = useRef({ x: 0, y: 0, span: DEFAULT_SPAN });
  // Déplacement (ordre en aperçu) ou redimensionnement (taille en aperçu)
  const [drag, setDrag] = useState<
    { mode: 'move'; id: number; order: number[] } | { mode: 'resize'; id: number; span: Span } | null
  >(null);
  // Sur mobile la grille est en une colonne et les tailles sont ignorées
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 768px)').matches);
  // Ratio largeur/hauteur réel de chaque flux, et largeur de la grille (pour le format des cases)
  const [aspects, setAspects] = useState<Record<number, number>>({});
  const [gridWidth, setGridWidth] = useState(0);

  const dayStart = useMemo(() => dayStartOf(day), [day]);
  const inPlayback = at !== null;

  useEffect(() => {
    api
      .cameras()
      .then(setCameras)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Impossible de charger les caméras.'));
  }, []);

  useEffect(() => {
    const range = { from: new Date(dayStart).toISOString(), to: new Date(dayStart + DAY_MS).toISOString() };
    const load = () => {
      api.recordings(range).then(setRecordings).catch(() => undefined);
      api.motionEvents(range).then(setMotionEvents).catch(() => undefined);
    };
    load();
    // Rafraîchit pendant que les segments s'enregistrent
    const timer = window.setInterval(load, 30_000);
    return () => window.clearInterval(timer);
  }, [dayStart]);

  // Fait avancer l'horloge de relecture pendant la lecture
  useEffect(() => {
    if (!playing || !inPlayback) return;
    let last = Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now();
      const delta = now - last;
      last = now;
      setAt((t) => (t === null ? t : t + delta));
    }, 250);
    return () => window.clearInterval(timer);
  }, [playing, inPlayback]);

  // Met en pause en arrivant à l'instant présent
  useEffect(() => {
    if (playing && at !== null && at >= Date.now()) setPlaying(false);
  }, [at, playing]);

  // Détections en direct (reconnaissance) : rafraîchies chaque seconde, uniquement en direct
  const [liveDetections, setLiveDetections] = useState<Record<number, DetectionFrame[]>>({});
  const anyDetecting = cameras?.some((c) => c.detectEnabled) ?? false;
  useEffect(() => {
    if (!anyDetecting || inPlayback) return;
    let active = true;
    const poll = () =>
      api
        .liveDetections()
        .then((data) => {
          if (!active) return;
          // Horloge du serveur recalée sur celle du navigateur (pour comparer avec l'image affichée)
          const offset = data.serverNow - Date.now();
          const cams: Record<number, DetectionFrame[]> = {};
          for (const [id, frames] of Object.entries(data.cameras)) {
            cams[Number(id)] = frames.map((f) => ({ at: f.at - offset, detections: f.detections }));
          }
          setLiveDetections(cams);
        })
        .catch(() => undefined);
    poll();
    const timer = window.setInterval(poll, 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [anyDetecting, inPlayback]);

  const enabled = useMemo(() => (cameras ?? []).filter((c) => c.enabled && c.rtspUrl), [cameras]);

  const ptz = usePtz(enabled);
  // Caméra dont le panneau PTZ est ouvert (une seule à la fois)
  const [ptzId, setPtzId] = useState<number | null>(null);
  const closePtz = useCallback(() => setPtzId(null), []);

  // Ordre d'affichage : ordre sauvegardé, puis les nouvelles caméras à la fin
  const ordered = useMemo(() => {
    const byId = new Map(enabled.map((c) => [c.id, c]));
    const ids = layout.order.filter((id) => byId.has(id));
    for (const c of enabled) if (!ids.includes(c.id)) ids.push(c.id);
    return ids.map((id) => byId.get(id)!);
  }, [enabled, layout.order]);

  const saveLayout = (next: Layout) => {
    setLayout(next);
    localStorage.setItem(LAYOUT_KEY, JSON.stringify({ ...next, version: 2 }));
  };

  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setGridWidth(el.clientWidth));
    ro.observe(el);
    setGridWidth(el.clientWidth);
    return () => ro.disconnect();
  }, [cameras]);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = () => setWide(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const spanOf = (id: number): Span => layout.spans[id] ?? DEFAULT_SPAN;

  const setPreset = (id: number, preset: Span) => saveLayout({ ...layout, spans: { ...layout.spans, [id]: preset } });

  const toggleFit = (id: number) => saveLayout({ ...layout, fit: { ...layout.fit, [id]: !layout.fit[id] } });

  const resetLayout = () => {
    setDrag(null);
    saveLayout({ order: [], spans: {}, fit: {} });
  };

  const rowPx = rowHeight(gridWidth);

  // Hauteur (en lignes) qui donne à la case le format réel de la caméra, si l'option est active
  const fitSpan = (id: number, span: Span): Span => {
    const aspect = aspects[id];
    if (!wide || !layout.fit[id] || !aspect || !gridWidth) return span;
    const colW = (gridWidth - GAP_PX * (COLUMNS - 1)) / COLUMNS;
    const tileW = span.w * colW + (span.w - 1) * GAP_PX;
    const tileH = tileW / aspect;
    return { w: span.w, h: clamp(Math.round((tileH + GAP_PX) / (rowPx + GAP_PX)), 1, MAX_FIT_H) };
  };

  const setVideoAspect = (id: number, ratio: number) =>
    setAspects((prev) => (prev[id] === ratio ? prev : { ...prev, [id]: ratio }));

  // Taille d'une colonne et d'une ligne (pas de déplacement) en pixels
  const steps = () => {
    const el = gridRef.current;
    const cellW = el ? (el.clientWidth - GAP_PX * (COLUMNS - 1)) / COLUMNS : 1;
    return { col: cellW + GAP_PX, row: rowPx + GAP_PX };
  };

  // Poignée de déplacement : glisser la tuile sur une autre la place à sa position
  const startMove = (e: PointerEvent, id: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    pointerStart.current = { x: e.clientX, y: e.clientY, span: spanOf(id) };
    setDrag({ mode: 'move', id, order: ordered.map((c) => c.id) });
  };

  // Poignée de redimensionnement (coin bas-droit)
  const startResize = (e: PointerEvent, id: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    pointerStart.current = { x: e.clientX, y: e.clientY, span: spanOf(id) };
    setDrag({ mode: 'resize', id, span: spanOf(id) });
  };

  // Suit le pointeur tant qu'une action est en cours et enregistre à la fin
  useEffect(() => {
    if (!drag) return;
    const onMove = (e: globalThis.PointerEvent) => {
      const dx = e.clientX - pointerStart.current.x;
      const dy = e.clientY - pointerStart.current.y;
      if (drag.mode === 'resize') {
        const { col, row } = steps();
        const base = pointerStart.current.span;
        const span = {
          w: clamp(Math.round(base.w + dx / col), 1, COLUMNS),
          h: clamp(Math.round(base.h + dy / row), 1, MAX_H),
        };
        if (span.w !== drag.span.w || span.h !== drag.span.h) setDrag({ ...drag, span });
        return;
      }
      const under = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-cam-id]');
      if (!under) return;
      const targetId = Number(under.dataset.camId);
      if (targetId === drag.id) return;
      const ids = drag.order.filter((id) => id !== drag.id);
      ids.splice(ids.indexOf(targetId), 0, drag.id);
      setDrag({ ...drag, order: ids });
    };
    const onUp = () => {
      const orderIds = drag.mode === 'move' ? drag.order : ordered.map((c) => c.id);
      const spans = drag.mode === 'resize' ? { ...layout.spans, [drag.id]: drag.span } : layout.spans;
      saveLayout({ ...layout, order: orderIds, spans });
      setDrag(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drag]);

  // Ordre affiché pendant un déplacement, sinon ordre enregistré
  // Mode agrandi : une seule caméra en grand, la timeline reste visible dessous
  const [focusId, setFocusId] = useState<number | null>(null);
  const activeFocus = focusId !== null && ordered.some((c) => c.id === focusId) ? focusId : null;
  const orderedShown =
    drag?.mode === 'move'
      ? drag.order.map((id) => ordered.find((c) => c.id === id)!).filter(Boolean)
      : ordered;
  const shownCameras = activeFocus !== null ? orderedShown.filter((c) => c.id === activeFocus) : orderedShown;
  const shownSpan = (id: number): Span =>
    drag?.mode === 'resize' && drag.id === id ? drag.span : spanOf(id);

  const toggleFocus = (id: number) => setFocusId((cur) => (cur === id ? null : id));

  const stopDoubleClick = (e: MouseEvent) => e.stopPropagation();

  const changeDay = (value: string) => {
    setDay(value);
    setAt(null);
    setPlaying(false);
  };

  const seek = (time: number) => {
    setAt(time);
    setPlaying(true);
  };

  if (error) return <p className="text-red-400">{error}</p>;
  if (!cameras) return <p className="text-slate-400">Chargement…</p>;

  if (enabled.length === 0) {
    return (
      <div className="text-center text-slate-400 mt-16">
        Aucune caméra active. Ajoute une caméra dans l'onglet <span className="text-slate-200">Caméras</span>.
      </div>
    );
  }

  return (
    <div className="space-y-4 pb-4">
      <div className="hidden md:flex flex-wrap items-center gap-3 text-sm text-slate-400">
        <span className="mr-auto hidden md:inline">Barre du haut : déplacer · coin bas-droit : redimensionner · double-clic : agrandir / réduire</span>
        <button onClick={resetLayout} className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700">
          Réinitialiser la disposition
        </button>
      </div>

      <div
        ref={gridRef}
        className="grid gap-4 grid-cols-1 md:grid-cols-4"
        style={wide ? { gridAutoRows: `${rowPx}px` } : undefined}
      >
        {shownCameras.map((c) => {
          const focused = activeFocus === c.id;
          const span = focused ? { w: COLUMNS, h: MAX_H } : fitSpan(c.id, shownSpan(c.id));
          const moving = drag?.mode === 'move' && drag.id === c.id;
          const resizing = drag?.mode === 'resize' && drag.id === c.id;
          return (
            <div
              key={c.id}
              data-cam-id={c.id}
              className={`group cam-tile relative min-h-0 aspect-video md:aspect-auto rounded-lg overflow-hidden ${
                moving || resizing ? 'ring-2 ring-sky-500 z-10' : ''
              }`}
              style={wide ? { gridColumn: `span ${span.w}`, gridRow: `span ${span.h}` } : undefined}
              onDoubleClick={() => toggleFocus(c.id)}
            >
              <ZoomPan>
                {inPlayback ? (
                  <RecordedPlayer
                    name={c.name}
                    recording={segmentAt(recordings, c.id, at)}
                    at={at}
                    playing={playing}
                    onVideoSize={(ratio) => setVideoAspect(c.id, ratio)}
                  />
                ) : (
                  <CameraPlayer
                    cameraId={c.id}
                    name={c.name}
                    onVideoSize={(ratio) => setVideoAspect(c.id, ratio)}
                    frames={c.detectEnabled ? liveDetections[c.id] ?? [] : undefined}
                    controls={
                      ptz[c.id] && (
                        <button
                          onClick={() => setPtzId((cur) => (cur === c.id ? null : c.id))}
                          className={`h-6 px-2 rounded ${ptzId === c.id ? 'bg-sky-600 hover:bg-sky-500' : 'bg-slate-700 hover:bg-slate-600'}`}
                          title="Contrôle PTZ (orientation et zoom)"
                          aria-pressed={ptzId === c.id}
                        >
                          ✥ PTZ
                        </button>
                      )
                    }
                  />
                )}
              </ZoomPan>
              {!inPlayback && ptzId === c.id && ptz[c.id] && (
                <PtzPanel cameraId={c.id} name={c.name} info={ptz[c.id]!} onClose={closePtz} />
              )}
              <div
                className="tile-tools absolute top-2 left-24 right-2 hidden md:flex items-center gap-1 rounded-md bg-black/60 p-1 text-xs transition-opacity md:opacity-0 md:group-hover:opacity-100 focus-within:opacity-100"
                onDoubleClick={stopDoubleClick}
              >
                <div
                  onPointerDown={(e) => startMove(e, c.id)}
                  className="flex-1 h-6 cursor-move select-none text-center text-slate-300 leading-6"
                  title="Glisser pour déplacer"
                >
                  ⠿ {c.name}
                </div>
                {(['S', 'M', 'L'] as const).map((k) => (
                  <button
                    key={k}
                    onClick={() => setPreset(c.id, PRESETS[k])}
                    className="w-6 h-6 rounded bg-slate-700 hover:bg-slate-600"
                    title={`Taille ${k}`}
                  >
                    {k}
                  </button>
                ))}
                <button
                  onClick={() => toggleFit(c.id)}
                  className={`px-2 h-6 rounded ${layout.fit[c.id] ? 'bg-sky-600 hover:bg-sky-500' : 'bg-slate-700 hover:bg-slate-600'}`}
                  title="Adapter la case au format réel de la caméra (sans zoom ni déformation)"
                >
                  Format caméra
                </button>
              </div>
              <div
                onPointerDown={(e) => startResize(e, c.id)}
                onDoubleClick={stopDoubleClick}
                className="absolute bottom-0 right-0 w-6 h-6 cursor-nwse-resize hidden md:block"
                title="Glisser pour redimensionner"
              >
                <div className="absolute bottom-1 right-1 w-3 h-3 border-r-2 border-b-2 border-slate-300/80" />
              </div>
            </div>
          );
        })}
      </div>

      <PlaybackBar
        day={day}
        onDayChange={changeDay}
        cameras={ordered}
        recordings={recordings}
        motionEvents={motionEvents}
        dayStart={dayStart}
        at={at}
        playing={playing}
        onSeek={seek}
        onPlayPause={() => setPlaying((p) => !p)}
        onLive={() => {
          setAt(null);
          setPlaying(false);
        }}
      />
    </div>
  );
}
