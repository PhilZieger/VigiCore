import { useState, type FormEvent } from 'react';
import { api, ApiError, type CurrentUser } from '../api';

interface Props {
  onLogin: (user: CurrentUser) => void;
}

export default function Login({ onLogin }: Props) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      onLogin(await api.login(username.trim(), password));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Une erreur est survenue.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6">
      <form onSubmit={handleSubmit} className="w-full max-w-sm rounded-2xl bg-slate-900/70 border border-slate-800 p-8 shadow-2xl space-y-5">
        <div className="text-center">
          <img src="/logo.svg" alt="" className="mx-auto mb-3 h-16 w-16" />
          <h1 className="text-2xl font-semibold">VigiCore</h1>
          <p className="text-slate-400 text-sm">Connecte-toi pour continuer</p>
        </div>

        <input
          autoFocus
          placeholder="Nom d'utilisateur"
          autoComplete="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          className="w-full rounded-lg bg-slate-800 border border-slate-700 px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-sky-500"
        />
        <input
          type="password"
          placeholder="Mot de passe"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="w-full rounded-lg bg-slate-800 border border-slate-700 px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-sky-500"
        />

        {error && <p className="text-sm text-red-400">{error}</p>}

        <button
          type="submit"
          disabled={submitting}
          className="w-full py-3 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-50 font-medium transition"
        >
          {submitting ? 'Connexion…' : 'Se connecter'}
        </button>
      </form>
    </div>
  );
}
