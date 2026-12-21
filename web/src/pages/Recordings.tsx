import { useEffect, useMemo, useState } from 'react';
import { api, ApiError, type Camera, type Recording } from '../api';

const DAY_MS = 86_400_000;
const errorOf = (err: unknown) => (err instanceof ApiError ? err.message : 'Une erreur est survenue.');

// Date locale au format AAAA-MM-JJ, utilisée par le champ de sélection du jour
const toDateInput = (d: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const formatTime = (iso: string) =>
  new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

const formatSize = (bytes: number) =>
  bytes > 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(2)} Go` : `${(bytes / 1_000_000).toFixed(1)} Mo`;

// Liste des enregistrements avec frise 24 h, style Surveillance Station
export default function Recordings() {
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [cameraId, setCameraId] = useState<number | 'all'>('all');
  const [day, setDay] = useState(() => toDateInput(new Date()));
  const [items, setItems] = useState<Recording[]>([]);
  const [selected, setSelected] = useState<Recording | null>(null);
  const [error, setError] = useState<string | null>(null);

  const dayStart = useMemo(() => {
    const [y, m, d] = day.split('-').map(Number);
    return new Date(y, m - 1, d).getTime();
  }, [day]);

  useEffect(() => {
    api.cameras().then(setCameras).catch((err) => setError(errorOf(err)));
  }, []);

  const load = () => {
    setError(null);
    api
      .recordings({
        cameraId: cameraId === 'all' ? undefined : cameraId,
        from: new Date(dayStart).toISOString(),
        to: new Date(dayStart + DAY_MS).toISOString(),
      })
      .then((list) => {
        setItems(list);
        setSelected((current) => (current && list.some((r) => r.id === current.id) ? current : null));
      })
      .catch((err) => setError(errorOf(err)));
  };

  useEffect(() => {
    load();
    // Rafraîchit pendant que le segment en cours s'enregistre
    const timer = window.setInterval(load, 30_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraId, dayStart]);

  const remove = async (rec: Recording) => {
    if (!window.confirm(`Supprimer l'enregistrement de ${formatTime(rec.startedAt)} ?`)) return;
    await api.deleteRecording(rec.id).catch((err) => setError(errorOf(err)));
    load();
  };

  const colors = ['bg-sky-500', 'bg-emerald-500', 'bg-amber-500', 'bg-fuchsia-500'];
  const colorOf = (camId: number) => colors[cameras.findIndex((c) => c.id === camId) % colors.length] ?? colors[0];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold mr-auto">Enregistrements</h2>
        <select
          className="rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm"
          value={cameraId}
          onChange={(e) => setCameraId(e.target.value === 'all' ? 'all' : Number(e.target.value))}
        >
          <option value="all">Toutes les caméras</option>
          {cameras.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <input
          type="date"
          className="rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm"
          value={day}
          onChange={(e) => e.target.value && setDay(e.target.value)}
        />
      </div>

      {error && <p className="text-red-400 text-sm">{error}</p>}

      {selected && (
        <div className="space-y-2 rounded-2xl border border-slate-800 bg-black overflow-hidden">
          <video key={selected.id} src={`/api/recordings/${selected.id}/file`} controls autoPlay className="w-full max-h-[70vh]" />
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-slate-900 text-sm">
            <span>
              {selected.cameraName} · {formatTime(selected.startedAt)} → {formatTime(selected.endedAt)} ·{' '}
              {formatSize(selected.sizeBytes)}
            </span>
            <div className="flex gap-2">
              <a
                href={`/api/recordings/${selected.id}/file?download=1`}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700"
              >
                Télécharger
              </a>
              <button onClick={() => remove(selected)} className="px-3 py-1.5 rounded-lg bg-red-900/60 hover:bg-red-800">
                Supprimer
              </button>
            </div>
          </div>
        </div>
      )}

      <section className="space-y-2 rounded-2xl border border-slate-800 bg-slate-900/50 p-4">
        <div className="relative h-12 rounded-lg bg-slate-800 overflow-hidden">
          {[0, 6, 12, 18, 24].map((h) => (
            <div key={h} className="absolute top-0 bottom-0 border-l border-slate-700" style={{ left: `${(h / 24) * 100}%` }} />
          ))}
          {items.map((r) => {
            const start = Math.max(new Date(r.startedAt).getTime() - dayStart, 0);
            const end = Math.min(new Date(r.endedAt).getTime() - dayStart, DAY_MS);
            const width = Math.max(((end - start) / DAY_MS) * 100, 0.3);
            return (
              <button
                key={r.id}
                title={`${r.cameraName} · ${formatTime(r.startedAt)}`}
                onClick={() => setSelected(r)}
                className={`absolute top-2 bottom-2 rounded ${colorOf(r.cameraId)} ${
                  selected?.id === r.id ? 'ring-2 ring-white' : 'opacity-80 hover:opacity-100'
                }`}
                style={{ left: `${(start / DAY_MS) * 100}%`, width: `${width}%` }}
              />
            );
          })}
        </div>
        <div className="relative h-4 mt-1 text-xs text-slate-500">
          {[0, 6, 12, 18, 24].map((h) => (
            <span key={h} className={`absolute top-0 ${h === 24 ? '-translate-x-full' : ''}`} style={{ left: `${(h / 24) * 100}%` }}>
              {String(h).padStart(2, '0')}h
            </span>
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="font-medium">
          {items.length} segment(s) ce jour-là
        </h3>
        {items.length === 0 && !error && (
          <p className="text-slate-400 text-sm">
            Aucun enregistrement. Activez l'enregistrement sur une caméra dans l'onglet Caméras.
          </p>
        )}
        <ul className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900/50">
          {items.map((r) => (
            <li key={r.id}>
              <button
                onClick={() => setSelected(r)}
                className={`w-full flex items-center justify-between gap-4 p-3 text-left hover:bg-slate-800/60 ${
                  selected?.id === r.id ? 'bg-slate-800' : ''
                }`}
              >
                <span className="text-sm">
                  <span className="font-medium">{r.cameraName}</span> · {formatTime(r.startedAt)} → {formatTime(r.endedAt)}
                </span>
                <span className="text-xs text-slate-400">{formatSize(r.sizeBytes)}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
