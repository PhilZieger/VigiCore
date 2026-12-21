import { useEffect, useState } from 'react';
import { api, type CurrentUser } from './api';
import SetupWizard from './pages/SetupWizard';
import Login from './pages/Login';
import Home from './pages/Home';

type Screen = 'loading' | 'setup' | 'login' | 'dashboard';

export default function App() {
  const [screen, setScreen] = useState<Screen>('loading');
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [error, setError] = useState<string | null>(null);

  const init = async () => {
    setError(null);
    try {
      const { configured } = await api.status();
      if (!configured) return setScreen('setup');
      try {
        setUser(await api.me());
        setScreen('dashboard');
      } catch {
        setScreen('login');
      }
    } catch {
      setError("Impossible de joindre le serveur VigiCore. Vérifie qu'il est démarré.");
    }
  };

  useEffect(() => {
    init();
  }, []);

  const handleAuthenticated = (u: CurrentUser) => {
    setUser(u);
    setScreen('dashboard');
  };

  const handleLogout = async () => {
    await api.logout();
    setUser(null);
    setScreen('login');
  };

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="max-w-md text-center space-y-4">
          <p className="text-red-400">{error}</p>
          <button onClick={init} className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500">
            Réessayer
          </button>
        </div>
      </div>
    );
  }

  if (screen === 'loading') {
    return <div className="min-h-screen flex items-center justify-center text-slate-400">Chargement…</div>;
  }
  if (screen === 'setup') return <SetupWizard onDone={handleAuthenticated} />;
  if (screen === 'login') return <Login onLogin={handleAuthenticated} />;
  return <Home user={user!} onLogout={handleLogout} />;
}
