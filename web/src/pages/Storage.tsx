import { useEffect, useState } from 'react';
import { api, ApiError, type StorageStatus } from '../api';

const GB = 1_000_000_000;
const buttonClass = 'px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-sm font-medium';
const inputClass = 'w-32 px-3 py-2 rounded-lg bg-slate-800 border border-slate-700 text-sm';
const errorOf = (err: unknown) => (err instanceof ApiError ? err.message : 'Une erreur est survenue.');
const formatGb = (bytes: number) => `${(bytes / GB).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} Go`;

// Espace disque des enregistrements : limite et rotation automatique
export default function Storage() {
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [maxGb, setMaxGb] = useState('');
  const [minFreeGb, setMinFreeGb] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const apply = (s: StorageStatus) => {
    setStatus(s);
    setMaxGb(String(s.maxGb));
    setMinFreeGb(String(s.minFreeGb));
  };

  useEffect(() => {
    api
      .storage()
      .then(apply)
      .catch((err) => setMessage({ kind: 'error', text: errorOf(err) }));
  }, []);

  if (!status) {
    return message ? <p className="text-red-400">{message.text}</p> : <p className="text-slate-400">Chargement…</p>;
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const max = Number(maxGb);
    const minFree = Number(minFreeGb);
    const willDelete = (max > 0 && status.usedBytes > max * GB) || (minFree > 0 && status.freeBytes < minFree * GB);
    if (willDelete && !window.confirm('Des enregistrements parmi les plus anciens vont être supprimés. Continuer ?')) {
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      apply(await api.updateStorage({ maxGb: max, minFreeGb: minFree }));
      setMessage({ kind: 'ok', text: 'Réglages enregistrés.' });
    } catch (err) {
      setMessage({ kind: 'error', text: errorOf(err) });
    } finally {
      setBusy(false);
    }
  };

  // La barre représente la limite choisie, sinon ce que les enregistrements pourraient occuper sur le disque
  const capacity = status.maxGb > 0 ? status.maxGb * GB : status.usedBytes + status.freeBytes;
  const percent = capacity > 0 ? Math.min(100, (status.usedBytes / capacity) * 100) : 0;

  return (
    <div className="space-y-6 max-w-3xl">
      <section className="rounded-xl bg-slate-900 border border-slate-800 p-5 space-y-3">
        <h3 className="font-semibold">Utilisation</h3>
        <div className="h-3 rounded-full bg-slate-800 overflow-hidden">
          <div className={`h-full ${percent > 90 ? 'bg-amber-500' : 'bg-sky-500'}`} style={{ width: `${percent}%` }} />
        </div>
        <p className="text-sm text-slate-300">
          Enregistrements : <strong>{formatGb(status.usedBytes)}</strong>
          {status.maxGb > 0 && <> sur {status.maxGb} Go autorisés</>}
        </p>
        <p className="text-sm text-slate-400">
          Disque : {formatGb(status.freeBytes)} libres sur {formatGb(status.totalBytes)}
        </p>
        {status.oldestRecordingAt && (
          <p className="text-sm text-slate-400">
            Plus ancien enregistrement : {new Date(status.oldestRecordingAt).toLocaleString('fr-FR')}
          </p>
        )}
      </section>

      <form onSubmit={save} className="rounded-xl bg-slate-900 border border-slate-800 p-5 space-y-4">
        <h3 className="font-semibold">Limites</h3>
        <label className="block">
          <span className="block text-sm text-slate-300 mb-1">Espace maximal des enregistrements (Go)</span>
          <input
            type="number"
            min={0}
            step="any"
            required
            value={maxGb}
            onChange={(e) => setMaxGb(e.target.value)}
            className={inputClass}
          />
          <span className="block text-xs text-slate-500 mt-1">0 = pas de limite.</span>
        </label>
        <label className="block">
          <span className="block text-sm text-slate-300 mb-1">Espace à garder libre sur le disque (Go)</span>
          <input
            type="number"
            min={0}
            step="any"
            required
            value={minFreeGb}
            onChange={(e) => setMinFreeGb(e.target.value)}
            className={inputClass}
          />
          <span className="block text-xs text-slate-500 mt-1">
            Évite de remplir le disque, même sans limite ci-dessus. 0 = désactivé.
          </span>
        </label>
        <p className="text-xs text-slate-500">
          Quand une limite est atteinte, les enregistrements les plus anciens (toutes caméras) sont supprimés. La durée de
          conservation de chaque caméra continue de s'appliquer.
        </p>
        <div className="flex items-center gap-4">
          <button type="submit" disabled={busy} className={buttonClass}>
            {busy ? 'Enregistrement…' : 'Enregistrer'}
          </button>
          {message && (
            <span className={message.kind === 'ok' ? 'text-emerald-400 text-sm' : 'text-red-400 text-sm'}>
              {message.text}
            </span>
          )}
        </div>
      </form>
    </div>
  );
}
