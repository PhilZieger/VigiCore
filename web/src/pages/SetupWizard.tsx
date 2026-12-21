import { useState, type FormEvent } from 'react';
import { api, ApiError, type CurrentUser } from '../api';

interface Props {
  onDone: (user: CurrentUser) => void;
}

const STEPS = ['Bienvenue', 'Compte administrateur', 'Terminé'];

function passwordStrength(pw: string): { score: number; label: string; color: string } {
  let score = 0;
  if (pw.length >= 8) score++;
  if (pw.length >= 12) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  if (score <= 2) return { score, label: 'Faible', color: 'bg-red-500' };
  if (score <= 3) return { score, label: 'Moyen', color: 'bg-amber-500' };
  return { score, label: 'Fort', color: 'bg-emerald-500' };
}

export default function SetupWizard({ onDone }: Props) {
  const [step, setStep] = useState(0);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const strength = passwordStrength(password);

  const validateAccount = (): string | null => {
    if (username.trim().length < 3) return "Le nom d'utilisateur doit contenir au moins 3 caractères.";
    if (password.length < 8) return 'Le mot de passe doit contenir au moins 8 caractères.';
    if (password !== confirm) return 'Les mots de passe ne correspondent pas.';
    return null;
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const validationError = validateAccount();
    if (validationError) return setError(validationError);

    setSubmitting(true);
    setError(null);
    try {
      await api.setup(username.trim(), password);
      const user = await api.login(username.trim(), password);
      setStep(2);
      onDone(user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Une erreur est survenue.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6">
      <div className="w-full max-w-lg">
        {/* Logo */}
        <div className="flex flex-col items-center mb-8">
          <div className="h-16 w-16 rounded-2xl bg-gradient-to-br from-sky-400 to-indigo-600 flex items-center justify-center shadow-lg shadow-sky-900/40">
            <svg viewBox="0 0 24 24" className="h-9 w-9 text-white" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M2 7h13v10H2z" strokeLinejoin="round" />
              <path d="m15 10 7-4v12l-7-4" strokeLinejoin="round" />
            </svg>
          </div>
          <h1 className="mt-4 text-3xl font-semibold tracking-tight">VigiCore</h1>
          <p className="text-slate-400 text-sm">Configuration initiale</p>
        </div>

        {/* Indicateur d'étapes */}
        <ol className="flex items-center justify-between mb-8">
          {STEPS.map((label, i) => (
            <li key={label} className="flex-1 flex flex-col items-center relative">
              <div
                className={`h-9 w-9 rounded-full flex items-center justify-center text-sm font-semibold transition ${
                  i <= step ? 'bg-sky-500 text-white' : 'bg-slate-800 text-slate-500'
                }`}
              >
                {i < step ? '✓' : i + 1}
              </div>
              <span className={`mt-2 text-xs ${i <= step ? 'text-slate-200' : 'text-slate-500'}`}>{label}</span>
              {i < STEPS.length - 1 && (
                <div
                  className={`absolute top-4 left-1/2 w-full h-0.5 -z-10 ${i < step ? 'bg-sky-500' : 'bg-slate-800'}`}
                />
              )}
            </li>
          ))}
        </ol>

        <div className="rounded-2xl bg-slate-900/70 border border-slate-800 p-8 shadow-2xl backdrop-blur">
          {step === 0 && (
            <div className="space-y-6">
              <div>
                <h2 className="text-xl font-semibold">Bienvenue 👋</h2>
                <p className="text-slate-400 mt-2 leading-relaxed">
                  VigiCore centralise tes caméras IP compatibles ONVIF : visionnage en direct, enregistrement,
                  lecture et détection d'événements.
                </p>
              </div>
              <ul className="space-y-3 text-sm text-slate-300">
                <li>• Créer le compte administrateur de cette installation</li>
                <li>• Ajouter tes caméras ensuite depuis l'interface</li>
              </ul>
              <button
                onClick={() => setStep(1)}
                className="w-full py-3 rounded-xl bg-sky-600 hover:bg-sky-500 font-medium transition"
              >
                Commencer
              </button>
            </div>
          )}

          {step === 1 && (
            <form onSubmit={handleCreate} className="space-y-5">
              <div>
                <h2 className="text-xl font-semibold">Compte administrateur</h2>
                <p className="text-slate-400 text-sm mt-1">
                  Ce compte aura tous les droits sur l'installation.
                </p>
              </div>

              <label className="block">
                <span className="text-sm text-slate-300">Nom d'utilisateur</span>
                <input
                  autoFocus
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="mt-1 w-full rounded-lg bg-slate-800 border border-slate-700 px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </label>

              <label className="block">
                <span className="text-sm text-slate-300">Mot de passe</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="mt-1 w-full rounded-lg bg-slate-800 border border-slate-700 px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
                {password && (
                  <div className="mt-2 flex items-center gap-3">
                    <div className="flex-1 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                      <div className={`h-full ${strength.color}`} style={{ width: `${(strength.score / 5) * 100}%` }} />
                    </div>
                    <span className="text-xs text-slate-400 w-12">{strength.label}</span>
                  </div>
                )}
              </label>

              <label className="block">
                <span className="text-sm text-slate-300">Confirmer le mot de passe</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  className="mt-1 w-full rounded-lg bg-slate-800 border border-slate-700 px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </label>

              {error && (
                <p className="text-sm text-red-400 bg-red-950/40 border border-red-900 rounded-lg px-3 py-2">{error}</p>
              )}

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setStep(0)}
                  className="px-5 py-3 rounded-xl bg-slate-800 hover:bg-slate-700 transition"
                >
                  Retour
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="flex-1 py-3 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 font-medium transition"
                >
                  {submitting ? 'Création…' : 'Créer le compte'}
                </button>
              </div>
            </form>
          )}

          {step === 2 && (
            <div className="text-center space-y-4 py-6">
              <div className="mx-auto h-16 w-16 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center text-3xl">
                ✓
              </div>
              <h2 className="text-xl font-semibold">Installation terminée</h2>
              <p className="text-slate-400">Redirection vers le tableau de bord…</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
