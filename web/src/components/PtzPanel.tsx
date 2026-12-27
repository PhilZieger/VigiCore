import { useCallback, useEffect, useRef, useState, type PointerEvent, type SyntheticEvent } from 'react';
import { api, type PtzInfo, type PtzPreset, type PtzVelocity } from '../api';

interface Props {
  cameraId: number;
  name: string;
  info: PtzInfo;
  onClose: () => void;
}

// Renvoi de la commande tant que le bouton est maintenu (le serveur arrête la caméra sans nouvelles)
const HEARTBEAT_MS = 800;
const SPEED_KEY = 'vigicore.ptzSpeed';

type Direction = [pan: number, tilt: number, zoom: number];

const PAD: { dir: Direction; icon: string; label: string }[] = [
  { dir: [-1, 1, 0], icon: '↖', label: 'Haut gauche' },
  { dir: [0, 1, 0], icon: '↑', label: 'Haut' },
  { dir: [1, 1, 0], icon: '↗', label: 'Haut droite' },
  { dir: [-1, 0, 0], icon: '←', label: 'Gauche' },
  { dir: [0, 0, 0], icon: '⌂', label: 'Position d’origine' },
  { dir: [1, 0, 0], icon: '→', label: 'Droite' },
  { dir: [-1, -1, 0], icon: '↙', label: 'Bas gauche' },
  { dir: [0, -1, 0], icon: '↓', label: 'Bas' },
  { dir: [1, -1, 0], icon: '↘', label: 'Bas droite' },
];

const KEYS: Record<string, Direction> = {
  ArrowUp: [0, 1, 0],
  ArrowDown: [0, -1, 0],
  ArrowLeft: [-1, 0, 0],
  ArrowRight: [1, 0, 0],
  '+': [0, 0, 1],
  '-': [0, 0, -1],
};

const BUTTON = 'rounded bg-slate-700 hover:bg-slate-600 active:bg-sky-600';

const loadSpeed = () => {
  const v = Number(localStorage.getItem(SPEED_KEY));
  return v >= 0.1 && v <= 1 ? v : 0.5;
};

const stopEvent = (e: SyntheticEvent) => e.stopPropagation();

export default function PtzPanel({ cameraId, name, info, onClose }: Props) {
  const [speed, setSpeed] = useState(loadSpeed);
  const [presets, setPresets] = useState<PtzPreset[] | null>(null);
  const [newName, setNewName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Les commandes partent une par une : l'arrêt ne doit jamais arriver avant le mouvement
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const moving = useRef<number | undefined>(undefined);
  const pending = useRef(false);

  const send = useCallback((command: () => Promise<unknown>) => {
    const job = chain.current.then(command).then(
      () => {
        setError(null);
        return true;
      },
      (err: Error) => {
        setError(err.message);
        return false;
      },
    );
    chain.current = job;
    return job;
  }, []);

  const stop = useCallback(() => {
    if (moving.current === undefined) return;
    window.clearInterval(moving.current);
    moving.current = undefined;
    void send(() => api.ptzStop(cameraId));
  }, [cameraId, send]);

  const start = useCallback(
    ([pan, tilt, zoom]: Direction) => {
      window.clearInterval(moving.current);
      const velocity: PtzVelocity = { pan: pan * speed, tilt: tilt * speed, zoom: zoom * speed };
      const move = () => {
        pending.current = true;
        void send(() => api.ptzMove(cameraId, velocity)).finally(() => (pending.current = false));
      };
      move();
      moving.current = window.setInterval(() => {
        if (!pending.current) move();
      }, HEARTBEAT_MS);
    },
    [cameraId, send, speed],
  );

  const loadPresets = useCallback(() => {
    void send(() => api.ptzPresets(cameraId).then(setPresets));
  }, [cameraId, send]);

  useEffect(loadPresets, [loadPresets]);

  // Arrêt de sécurité : panneau fermé, fenêtre quittée ou page masquée
  useEffect(() => {
    window.addEventListener('blur', stop);
    document.addEventListener('visibilitychange', stop);
    return () => {
      window.removeEventListener('blur', stop);
      document.removeEventListener('visibilitychange', stop);
      stop();
    };
  }, [stop]);

  useEffect(() => {
    const allowed = (d: Direction) => (d[2] ? info.zoom : info.panTilt);
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') return onClose();
      const dir = KEYS[e.key];
      if (!dir || !allowed(dir)) return;
      e.preventDefault();
      if (!e.repeat) start(dir);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (KEYS[e.key]) stop();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [info, onClose, start, stop]);

  // Appui maintenu : la caméra bouge jusqu'au relâchement
  const hold = (dir: Direction) => ({
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      start(dir);
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    onLostPointerCapture: stop,
  });

  const changeSpeed = (value: number) => {
    setSpeed(value);
    localStorage.setItem(SPEED_KEY, String(value));
  };

  const savePreset = async () => {
    const trimmed = newName?.trim();
    if (!trimmed) return;
    if (await send(() => api.ptzSavePreset(cameraId, trimmed))) {
      setNewName(null);
      loadPresets();
    }
  };

  const removePreset = async (preset: PtzPreset) => {
    if (!window.confirm(`Supprimer la position « ${preset.name} » ?`)) return;
    if (await send(() => api.ptzRemovePreset(cameraId, preset.token))) loadPresets();
  };

  return (
    <div
      className="ptz-panel fixed inset-x-2 bottom-2 z-50 max-h-[60vh] overflow-y-auto md:absolute md:inset-x-auto md:right-2 md:bottom-12 md:z-20 md:max-h-[calc(100%-3.5rem)] md:w-52 rounded-lg border border-slate-700 bg-slate-900/90 p-2 text-xs select-none cursor-default"
      onPointerDown={stopEvent}
      onDoubleClick={stopEvent}
      onContextMenu={(e) => e.preventDefault()}
      role="group"
      aria-label={`Contrôle PTZ de ${name}`}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="truncate font-medium">PTZ · {name}</span>
        <button onClick={onClose} className={`w-6 h-6 shrink-0 ${BUTTON}`} title="Fermer (Échap)">
          ✕
        </button>
      </div>

      <div className="flex items-center justify-center gap-2 touch-none">
        {info.panTilt && (
          <div className="grid grid-cols-3 gap-1 text-base">
            {PAD.map(({ dir, icon, label }) => {
              const center = !dir[0] && !dir[1];
              if (center && !info.home) return <span key={label} />;
              return (
                <button
                  key={label}
                  {...(center ? { onClick: () => void send(() => api.ptzHome(cameraId)) } : hold(dir))}
                  className={`w-10 h-10 md:w-8 md:h-8 ${BUTTON}`}
                  title={label}
                  aria-label={label}
                >
                  {icon}
                </button>
              );
            })}
          </div>
        )}
        {info.zoom && (
          <div className="flex flex-col gap-1 text-base">
            <button {...hold([0, 0, 1])} className={`w-10 h-10 md:w-8 md:h-8 ${BUTTON}`} title="Zoom avant (+)">
              +
            </button>
            <span className="text-center text-[10px] text-slate-400">Zoom</span>
            <button {...hold([0, 0, -1])} className={`w-10 h-10 md:w-8 md:h-8 ${BUTTON}`} title="Zoom arrière (−)">
              −
            </button>
          </div>
        )}
      </div>

      <label className="mt-2 flex items-center gap-2">
        Vitesse
        <input
          type="range"
          min={0.1}
          max={1}
          step={0.1}
          value={speed}
          onChange={(e) => changeSpeed(Number(e.target.value))}
          className="min-w-0 flex-1 accent-sky-500"
        />
      </label>

      <div className="mt-2 border-t border-slate-700 pt-2">
        <div className="mb-1 text-slate-400">Positions enregistrées</div>
        {presets?.length === 0 && <div className="mb-1 text-slate-500">Aucune</div>}
        {presets?.map((p) => (
          <div key={p.token} className="mb-1 flex gap-1">
            <button
              onClick={() => void send(() => api.ptzGotoPreset(cameraId, p.token))}
              className={`min-w-0 flex-1 truncate px-2 py-1 text-left ${BUTTON}`}
              title={`Aller à « ${p.name} »`}
            >
              {p.name}
            </button>
            <button onClick={() => void removePreset(p)} className={`w-6 shrink-0 ${BUTTON}`} title="Supprimer">
              🗑
            </button>
          </div>
        ))}
        {newName === null ? (
          <button onClick={() => setNewName('')} className={`w-full px-2 py-1 ${BUTTON}`}>
            + Enregistrer cette position
          </button>
        ) : (
          <form
            className="flex gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              void savePreset();
            }}
          >
            <input
              autoFocus
              value={newName}
              maxLength={64}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Nom"
              className="min-w-0 flex-1 rounded border border-slate-600 bg-slate-800 px-2 py-1"
            />
            <button type="submit" className={`px-2 ${BUTTON}`}>
              OK
            </button>
          </form>
        )}
      </div>

      {error && <div className="mt-2 text-amber-400">{error}</div>}
    </div>
  );
}
