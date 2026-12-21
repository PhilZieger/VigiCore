import { useState } from 'react';
import type { CurrentUser } from '../api';
import Live from './Live';
import Cameras from './Cameras';
import Recordings from './Recordings';
import Users from './Users';
import Notifications from './Notifications';
import AiSettings from './AiSettings';
import Feedback from './Feedback';

interface Props {
  user: CurrentUser;
  onLogout: () => void;
}

type Tab = 'live' | 'recordings' | 'cameras' | 'feedback' | 'notifications' | 'ai' | 'users';

interface NavItem {
  id: Tab;
  label: string;
  icon: string;
}

const mainItems: NavItem[] = [
  { id: 'live', label: 'Vue live', icon: '▶' },
  { id: 'recordings', label: 'Enregistrements', icon: '⏺' },
  { id: 'cameras', label: 'Caméras', icon: '📷' },
];

const titles: Record<Tab, string> = {
  live: 'Vue live',
  recordings: 'Enregistrements',
  cameras: 'Caméras',
  notifications: 'Notifications',
  feedback: 'Retours',
  ai: 'Intelligence artificielle',
  users: 'Utilisateurs',
};

const roleLabels: Record<CurrentUser['role'], string> = {
  admin: 'Administrateur',
  operator: 'Opérateur',
  viewer: 'Lecteur',
};

export default function Home({ user, onLogout }: Props) {
  const [tab, setTab] = useState<Tab>('live');
  // Dernier onglet quitté, transmis au formulaire de retour pour savoir d'où vient le problème
  const [lastTab, setLastTab] = useState<Tab>('live');
  const [adminOpen, setAdminOpen] = useState(true);
  const canWrite = user.role === 'admin' || user.role === 'operator';
  const isAdmin = user.role === 'admin';
  // Les notifications sont accessibles aux opérateurs ; la gestion des utilisateurs est réservée à l'administrateur.
  const adminItems: NavItem[] = [
    ...(canWrite ? [{ id: 'notifications' as const, label: 'Notifications', icon: '🔔' }] : []),
    ...(isAdmin ? [{ id: 'feedback' as const, label: 'Retours', icon: '💬' }] : []),
    ...(isAdmin ? [{ id: 'ai' as const, label: 'Intelligence artificielle', icon: '🧠' }] : []),
    ...(isAdmin ? [{ id: 'users' as const, label: 'Utilisateurs', icon: '👤' }] : []),
  ];
  // La vue Live utilise toute la largeur disponible ; les autres pages sont limitées en largeur.
  const contentWidth = tab === 'live' ? 'w-full' : 'max-w-6xl mx-auto';

  const navButton = (item: NavItem) => (
    <button
      key={item.id}
      onClick={() => {
        if (item.id !== tab) setLastTab(tab);
        setTab(item.id);
      }}
      className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-sm text-left transition ${
        tab === item.id ? 'bg-sky-600 text-white' : 'text-slate-400 hover:bg-slate-800 hover:text-slate-100'
      }`}
    >
      <span className="w-5 text-center">{item.icon}</span>
      {item.label}
    </button>
  );

  return (
    <div className="min-h-screen flex">
      <aside className="w-60 shrink-0 sticky top-0 h-screen flex flex-col bg-slate-900 border-r border-slate-800">
        <div className="px-5 py-5 border-b border-slate-800">
          <h1 className="text-lg font-semibold tracking-wide">VigiCore</h1>
          <p className="text-xs text-slate-500">Surveillance IP</p>
        </div>

        <nav className="flex-1 overflow-y-auto p-3 space-y-1">
          {mainItems.map(navButton)}

          {adminItems.length > 0 && (
            <div className="pt-4">
              <button
                onClick={() => setAdminOpen((o) => !o)}
                className="w-full flex items-center justify-between px-3 py-2 text-xs font-semibold uppercase tracking-wider text-slate-500 hover:text-slate-300"
              >
                Administration
                <span className={`transition-transform ${adminOpen ? 'rotate-90' : ''}`}>›</span>
              </button>
              {adminOpen && <div className="mt-1 space-y-1">{adminItems.map(navButton)}</div>}
            </div>
          )}
        </nav>

        <div className="p-4 border-t border-slate-800 text-sm">
          <p className="font-medium truncate">{user.username}</p>
          <p className="text-xs text-slate-500 mb-3">{roleLabels[user.role]}</p>
          <button
            onClick={onLogout}
            className="w-full px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
          >
            Déconnexion
          </button>
        </div>
      </aside>

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="px-8 py-5 border-b border-slate-800">
          <h2 className="text-xl font-semibold">{titles[tab]}</h2>
        </header>
        <main className={`${contentWidth} w-full p-6 flex-1`}>
          {tab === 'live' && <Live />}
          {tab === 'recordings' && <Recordings />}
          {tab === 'cameras' && <Cameras canWrite={canWrite} />}
          {tab === 'notifications' && canWrite && <Notifications />}
          {tab === 'feedback' && isAdmin && <Feedback fromSection={titles[lastTab]} />}
          {tab === 'ai' && isAdmin && <AiSettings />}
          {tab === 'users' && isAdmin && <Users currentUser={user} />}
        </main>
      </div>
    </div>
  );
}
