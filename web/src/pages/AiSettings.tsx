import { useEffect, useState } from 'react';
import { api, ApiError, type AiSettingsResponse } from '../api';

const buttonClass = 'px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-sm font-medium';
const errorOf = (err: unknown) => (err instanceof ApiError ? err.message : 'Une erreur est survenue.');

// Réglages de l'analyse IA : charge processeur et seuils par classe pour limiter les faux positifs
export default function AiSettings() {
  const [settings, setSettings] = useState<AiSettingsResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    api
      .aiSettings()
      .then(setSettings)
      .catch((err) => setMessage({ kind: 'error', text: errorOf(err) }));
  }, []);

  if (!settings) {
    return message ? <p className="text-red-400">{message.text}</p> : <p className="text-slate-400">Chargement…</p>;
  }

  const updateClass = (id: number, patch: Partial<{ enabled: boolean; threshold: number }>) =>
    setSettings({
      ...settings,
      classes: settings.classes.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    });

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const saved = await api.updateAiSettings({
        cpuThreads: settings.cpuThreads,
        tiles: settings.tiles,
        classes: Object.fromEntries(
          settings.classes.map((c) => [String(c.id), { enabled: c.enabled, threshold: c.threshold }]),
        ),
      });
      setSettings(saved);
      setMessage({ kind: 'ok', text: 'Réglages enregistrés. Appliqués immédiatement.' });
    } catch (err) {
      setMessage({ kind: 'error', text: errorOf(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6 max-w-3xl">
      <section className="rounded-xl bg-slate-900 border border-slate-800 p-5 space-y-4">
        <h3 className="font-semibold">Processeur</h3>
        <label className="block">
          <span className="text-sm text-slate-300">
            Threads CPU pour l'IA : <strong>{settings.cpuThreads}</strong> / {settings.maxCpuThreads}
          </span>
          <input
            type="range"
            min={1}
            max={settings.maxCpuThreads}
            value={settings.cpuThreads}
            onChange={(e) => setSettings({ ...settings, cpuThreads: Number(e.target.value) })}
            className="w-full mt-2"
          />
          <p className="text-xs text-slate-500 mt-1">
            Moins de threads = moins de charge, mais détection plus lente. Trop élevé peut ralentir le direct.
          </p>
        </label>
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={settings.tiles}
            onChange={(e) => setSettings({ ...settings, tiles: e.target.checked })}
            className="mt-1"
          />
          <span>
            <span className="text-sm text-slate-200">Analyse par tuiles (petits objets)</span>
            <span className="block text-xs text-slate-500">
              Ajoute 4 analyses par image : meilleure détection à distance, mais environ 5 fois plus de calcul.
            </span>
          </span>
        </label>
      </section>

      <section className="rounded-xl bg-slate-900 border border-slate-800 p-5 space-y-3">
        <h3 className="font-semibold">Niveau de détection par type</h3>
        <p className="text-xs text-slate-500">
          Seuil plus haut = moins de faux positifs, mais risque de manquer des objets. Désactivez un type pour l'ignorer.
        </p>
        <div className="divide-y divide-slate-800">
          {settings.classes.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center gap-4 py-2">
              <label className="flex items-center gap-2 w-40">
                <input
                  type="checkbox"
                  checked={c.enabled}
                  onChange={(e) => updateClass(c.id, { enabled: e.target.checked })}
                />
                <span className="capitalize">{c.label}</span>
              </label>
              <input
                type="range"
                min={5}
                max={95}
                step={1}
                value={Math.round(c.threshold * 100)}
                disabled={!c.enabled}
                onChange={(e) => updateClass(c.id, { threshold: Number(e.target.value) / 100 })}
                className="flex-1 min-w-40 disabled:opacity-40"
              />
              <span className="w-28 text-sm tabular-nums text-slate-300">
                Seuil {Math.round(c.threshold * 100)} %
              </span>
            </div>
          ))}
        </div>
      </section>

      <div className="flex items-center gap-4">
        <button type="button" onClick={save} disabled={busy} className={buttonClass}>
          {busy ? 'Enregistrement…' : 'Enregistrer'}
        </button>
        {message && (
          <span className={message.kind === 'ok' ? 'text-emerald-400 text-sm' : 'text-red-400 text-sm'}>
            {message.text}
          </span>
        )}
      </div>
    </div>
  );
}
