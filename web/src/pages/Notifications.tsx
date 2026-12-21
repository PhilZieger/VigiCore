import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type NotificationChannel } from '../api';

const fieldClass =
  'w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sky-500';
const buttonClass = 'px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-sm font-medium';
const errorOf = (err: unknown) => (err instanceof ApiError ? err.message : 'Une erreur est survenue.');

// Canaux de notification (Discord) : ajout, test, activation et suppression
export default function Notifications() {
  const [channels, setChannels] = useState<NotificationChannel[]>([]);
  const [name, setName] = useState('Discord');
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const refresh = () =>
    api
      .notificationChannels()
      .then(setChannels)
      .catch((err) => setMessage({ kind: 'error', text: errorOf(err) }));

  useEffect(() => {
    refresh();
  }, []);

  const run = async (action: () => Promise<unknown>, okText?: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      if (okText) setMessage({ kind: 'ok', text: okText });
      await refresh();
    } catch (err) {
      setMessage({ kind: 'error', text: errorOf(err) });
    } finally {
      setBusy(false);
    }
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api.createNotificationChannel({ name: name.trim() || 'Discord', target: target.trim() });
      setTarget('');
    }, 'Canal ajouté.');
  };

  return (
    <div className="space-y-6">
      <section className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/50 p-6">
        <div>
          <h3 className="text-base font-semibold">Canaux Discord</h3>
          <p className="text-sm text-slate-400">
            Reçoit une alerte avec une capture quand une personne, un véhicule ou un animal est détecté. Activez les
            alertes caméra par caméra dans l'onglet « Détection » de chaque caméra.
          </p>
        </div>

        <form onSubmit={add} className="grid gap-3 md:grid-cols-[1fr_2fr_auto]">
          <input
            className={fieldClass}
            placeholder="Nom du canal"
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <input
            className={fieldClass}
            placeholder="URL du webhook Discord"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            required
          />
          <button type="submit" disabled={busy || !target.trim()} className={buttonClass}>
            Ajouter Discord
          </button>
        </form>
        <p className="text-xs text-slate-400">
          Discord : salon → Modifier → Intégrations → Webhooks → Nouveau webhook → Copier l'URL.
        </p>

        {channels.length === 0 && <p className="text-sm text-slate-400">Aucun canal configuré.</p>}
        {channels.length > 0 && (
          <ul className="divide-y divide-slate-800 rounded-xl border border-slate-800">
            {channels.map((ch) => (
              <li key={ch.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">
                    {ch.name} <span className="text-xs text-slate-400">· Discord · {ch.target}</span>
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={ch.enabled}
                      disabled={busy}
                      onChange={() => run(() => api.updateNotificationChannel(ch.id, { enabled: !ch.enabled }))}
                    />
                    Activé
                  </label>
                  <button
                    disabled={busy}
                    onClick={() => run(() => api.testNotificationChannel(ch.id), 'Message de test envoyé.')}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-sm"
                  >
                    Tester
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm(`Supprimer le canal « ${ch.name} » ?`)) {
                        void run(() => api.deleteNotificationChannel(ch.id));
                      }
                    }}
                    className="px-3 py-1.5 rounded-lg bg-red-900/60 hover:bg-red-800 disabled:opacity-50 text-sm"
                  >
                    Supprimer
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {message && (
          <p className={`text-sm ${message.kind === 'ok' ? 'text-emerald-400' : 'text-red-400'}`}>{message.text}</p>
        )}
      </section>
    </div>
  );
}
