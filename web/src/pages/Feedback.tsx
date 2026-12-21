import { useState, type FormEvent } from 'react';
import { api, ApiError, type FeedbackContext, type FeedbackKind } from '../api';

const fieldClass =
  'w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-sky-500';
const buttonClass = 'px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-sm font-medium';
const errorOf = (err: unknown) => (err instanceof ApiError ? err.message : 'Une erreur est survenue.');

const kindLabels: Record<FeedbackKind, string> = {
  bug: 'Bug',
  suggestion: 'Suggestion',
};

function readGpu(): string | null {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl');
    if (!gl) return null;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : null;
  } catch {
    return null;
  }
}

// Contexte technique du navigateur : aucune adresse IP ni identifiant n'est collecté côté client
function collectContext(section: string): FeedbackContext {
  return {
    section,
    userAgent: navigator.userAgent,
    language: navigator.language,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    screen: `${screen.width}x${screen.height} (x${window.devicePixelRatio})`,
    cpuCores: navigator.hardwareConcurrency ?? null,
    gpu: readGpu(),
  };
}

// Retours envoyés au développeur (bugs et suggestions), réservés à l'administrateur
export default function Feedback({ fromSection }: { fromSection: string }) {
  const [kind, setKind] = useState<FeedbackKind>('bug');
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [contact, setContact] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      await api.sendFeedback({
        kind,
        title: title.trim(),
        message: message.trim(),
        contact: contact.trim() || undefined,
        context: collectContext(fromSection),
      });
      setTitle('');
      setMessage('');
      setContact('');
      setNotice({ kind: 'ok', text: 'Merci, votre retour a bien été envoyé.' });
    } catch (err) {
      setNotice({ kind: 'error', text: errorOf(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/50 p-6 w-full">
      <div>
        <h3 className="text-base font-semibold">Envoyer un retour</h3>
        <p className="text-sm text-slate-400">
          Signalez un bug ou proposez une amélioration. Décrivez ce que vous faisiez et ce qui s'est passé.
        </p>
      </div>

      <form onSubmit={send} className="space-y-3">
        <div className="flex gap-2">
          {(Object.keys(kindLabels) as FeedbackKind[]).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setKind(k)}
              className={`px-3 py-1.5 rounded-lg text-sm ${
                kind === k ? 'bg-sky-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              {kindLabels[k]}
            </button>
          ))}
        </div>
        <input
          className={fieldClass}
          placeholder="Titre court"
          maxLength={120}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
          minLength={3}
        />
        <textarea
          className={`${fieldClass} min-h-56 resize-y`}
          placeholder="Description"
          maxLength={2000}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          required
          minLength={10}
        />
        <input
          className={fieldClass}
          type="email"
          placeholder="Votre email (facultatif, pour être recontacté)"
          maxLength={254}
          value={contact}
          onChange={(e) => setContact(e.target.value)}
        />
        <p className="text-xs text-slate-500">
          Avec votre retour, l'application transmet le nom d'utilisateur, la page, le navigateur, le système, la résolution
          d'écran, le nombre de cœurs du processeur et la carte graphique, pour faciliter la correction.
          Ces informations ne sont pas stockées ici et l'adresse IP n'est pas conservée.
        </p>
        <div className="flex items-center justify-between gap-3">
          <p className={`text-sm ${notice?.kind === 'error' ? 'text-red-400' : 'text-emerald-400'}`}>
            {notice?.text}
          </p>
          <button
            type="submit"
            disabled={busy || title.trim().length < 3 || message.trim().length < 10}
            className={buttonClass}
          >
            Envoyer
          </button>
        </div>
      </form>
    </section>
  );
}
