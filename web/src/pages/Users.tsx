import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError, type AppUser, type CurrentUser } from '../api';

const fieldClass =
  'w-full rounded-lg bg-slate-800 border border-slate-700 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-sky-500';
const primaryButton =
  'px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-sm font-medium';
const secondaryButton =
  'px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-sm font-medium';
const dangerButton = 'px-4 py-2 rounded-lg bg-red-700 hover:bg-red-600 disabled:opacity-50 text-sm font-medium';
const iconButton =
  'p-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800 disabled:opacity-30 disabled:hover:bg-transparent';
const card = 'rounded-2xl bg-slate-900 border border-slate-800';
const errorOf = (err: unknown) => (err instanceof ApiError ? err.message : 'Une erreur est survenue.');

type Role = AppUser['role'];

const roleLabels: Record<Role, string> = {
  admin: 'Administrateur',
  operator: 'Opérateur',
  viewer: 'Lecteur',
};

const roleBadge: Record<Role, string> = {
  admin: 'bg-violet-500/15 text-violet-300 ring-violet-500/30',
  operator: 'bg-amber-500/15 text-amber-300 ring-amber-500/30',
  viewer: 'bg-slate-500/15 text-slate-300 ring-slate-500/30',
};

const roles: Role[] = ['admin', 'operator', 'viewer'];

type Dialog = { kind: 'create' } | { kind: 'password'; user: AppUser } | { kind: 'delete'; user: AppUser } | null;

// Page de gestion des comptes (administrateur) et changement du mot de passe personnel
export default function Users({ currentUser }: { currentUser: CurrentUser }) {
  const [users, setUsers] = useState<AppUser[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<Dialog>(null);

  const load = () =>
    api
      .users()
      .then(setUsers)
      .catch((err) => setError(errorOf(err)));

  useEffect(() => {
    load();
  }, []);

  // Exécute une action puis recharge la liste ; renvoie true en cas de succès (pour fermer les fenêtres)
  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    setError(null);
    try {
      await action();
      await load();
      return true;
    } catch (err) {
      setError(errorOf(err));
      return false;
    }
  };

  const counts = useMemo(() => {
    const c: Record<Role, number> = { admin: 0, operator: 0, viewer: 0 };
    users.forEach((u) => c[u.role]++);
    return c;
  }, [users]);

  const filtered = users.filter((u) => u.username.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold">Comptes d'accès</h3>
          <p className="text-sm text-slate-400">Gérez qui peut se connecter et ce qu'il peut faire.</p>
        </div>
        <button onClick={() => setDialog({ kind: 'create' })} className={primaryButton}>
          + Nouvel utilisateur
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">{error}</div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Total" value={users.length} />
        <Stat label="Administrateurs" value={counts.admin} />
        <Stat label="Opérateurs" value={counts.operator} />
        <Stat label="Lecteurs" value={counts.viewer} />
      </div>

      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 p-4">
          <input
            className={`${fieldClass} max-w-xs`}
            placeholder="Rechercher un utilisateur…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <span className="text-xs text-slate-500">
            {filtered.length} sur {users.length}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-4 py-3 font-medium">Utilisateur</th>
                <th className="px-4 py-3 font-medium">Rôle</th>
                <th className="px-4 py-3 font-medium">Créé le</th>
                <th className="px-4 py-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800">
              {filtered.map((user) => {
                const isSelf = user.id === currentUser.id;
                const isLastAdmin = user.role === 'admin' && counts.admin <= 1;
                return (
                  <tr key={user.id} className="hover:bg-slate-800/40">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <div className="flex h-9 w-9 items-center justify-center rounded-full bg-sky-600/20 text-sky-300 font-semibold">
                          {user.username.slice(0, 2).toUpperCase()}
                        </div>
                        <div>
                          <p className="font-medium">
                            {user.username}
                            {isSelf && <span className="ml-2 text-xs text-slate-500">(vous)</span>}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <select
                        value={user.role}
                        disabled={isSelf}
                        title={isSelf ? 'Vous ne pouvez pas modifier votre propre rôle' : 'Changer le rôle'}
                        onChange={(e) => run(() => api.updateUser(user.id, { role: e.target.value as Role }))}
                        className={`rounded-full px-3 py-1 text-xs font-medium ring-1 bg-transparent disabled:opacity-60 ${roleBadge[user.role]}`}
                      >
                        {roles.map((r) => (
                          <option key={r} value={r} className="bg-slate-900 text-slate-100">
                            {roleLabels[r]}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-4 py-3 text-slate-400">
                      {new Date(user.created_at + 'Z').toLocaleDateString()}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-1">
                        <button
                          onClick={() => setDialog({ kind: 'password', user })}
                          className={iconButton}
                          title="Réinitialiser le mot de passe"
                        >
                          🔑
                        </button>
                        <button
                          onClick={() => setDialog({ kind: 'delete', user })}
                          disabled={isSelf || isLastAdmin}
                          className={iconButton}
                          title={
                            isSelf
                              ? 'Vous ne pouvez pas supprimer votre compte'
                              : isLastAdmin
                                ? 'Impossible de supprimer le dernier administrateur'
                                : 'Supprimer'
                          }
                        >
                          🗑
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-4 py-10 text-center text-slate-500">
                    Aucun utilisateur trouvé.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <PasswordSection />

      {dialog?.kind === 'create' && (
        <Modal title="Nouvel utilisateur" onClose={() => setDialog(null)}>
          <CreateForm
            onSubmit={(input) =>
              run(() => api.createUser(input)).then((ok) => {
                if (ok) setDialog(null);
                return ok;
              })
            }
          />
        </Modal>
      )}

      {dialog?.kind === 'password' && (
        <Modal title={`Réinitialiser le mot de passe de ${dialog.user.username}`} onClose={() => setDialog(null)}>
          <PasswordResetForm
            onSubmit={(password) =>
              run(() => api.updateUser(dialog.user.id, { password })).then((ok) => {
                if (ok) setDialog(null);
                return ok;
              })
            }
            onCancel={() => setDialog(null)}
          />
        </Modal>
      )}

      {dialog?.kind === 'delete' && (
        <Modal title="Supprimer le compte" onClose={() => setDialog(null)}>
          <p className="text-sm text-slate-300">
            Le compte <span className="font-semibold">{dialog.user.username}</span> sera supprimé définitivement. Cette
            action est irréversible.
          </p>
          <div className="mt-6 flex justify-end gap-2">
            <button onClick={() => setDialog(null)} className={secondaryButton}>
              Annuler
            </button>
            <button
              onClick={() =>
                run(() => api.deleteUser(dialog.user.id)).then((ok) => {
                  if (ok) setDialog(null);
                })
              }
              className={dangerButton}
            >
              Supprimer
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className={`${card} p-5`}>
      <p className="text-xs uppercase tracking-wider text-slate-500">{label}</p>
      <p className="mt-2 text-2xl font-semibold">{value}</p>
    </div>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className={`${card} w-full max-w-md p-6 shadow-2xl`} onClick={(e) => e.stopPropagation()}>
        <div className="mb-5 flex items-center justify-between">
          <h4 className="text-lg font-semibold">{title}</h4>
          <button onClick={onClose} className={iconButton} aria-label="Fermer">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function CreateForm({ onSubmit }: { onSubmit: (input: { username: string; password: string; role: Role }) => Promise<boolean> }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('viewer');
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    await onSubmit({ username, password, role });
    setSaving(false);
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <label className="block text-sm">
        <span className="text-slate-400">Nom d'utilisateur</span>
        <input className={fieldClass} value={username} onChange={(e) => setUsername(e.target.value)} required minLength={3} />
      </label>
      <label className="block text-sm">
        <span className="text-slate-400">Mot de passe (8 caractères minimum)</span>
        <input
          type="password"
          className={fieldClass}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          minLength={8}
        />
      </label>
      <label className="block text-sm">
        <span className="text-slate-400">Rôle</span>
        <select className={fieldClass} value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {roles.map((r) => (
            <option key={r} value={r}>
              {roleLabels[r]}
            </option>
          ))}
        </select>
      </label>
      <div className="flex justify-end pt-2">
        <button type="submit" disabled={saving} className={primaryButton}>
          Créer le compte
        </button>
      </div>
    </form>
  );
}

function PasswordResetForm({ onSubmit, onCancel }: { onSubmit: (password: string) => Promise<boolean>; onCancel: () => void }) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (password !== confirm) {
      setLocalError('Les mots de passe ne correspondent pas.');
      return;
    }
    setLocalError(null);
    setSaving(true);
    await onSubmit(password);
    setSaving(false);
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <label className="block text-sm">
        <span className="text-slate-400">Nouveau mot de passe</span>
        <input
          type="password"
          className={fieldClass}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          minLength={8}
        />
      </label>
      <label className="block text-sm">
        <span className="text-slate-400">Confirmer</span>
        <input
          type="password"
          className={fieldClass}
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          required
          minLength={8}
        />
      </label>
      {localError && <p className="text-sm text-red-400">{localError}</p>}
      <div className="flex justify-end gap-2 pt-2">
        <button type="button" onClick={onCancel} className={secondaryButton}>
          Annuler
        </button>
        <button type="submit" disabled={saving} className={primaryButton}>
          Enregistrer
        </button>
      </div>
    </form>
  );
}

function PasswordSection() {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      await api.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setMessage({ ok: true, text: 'Mot de passe modifié.' });
    } catch (err) {
      setMessage({ ok: false, text: errorOf(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className={`${card} p-6`}>
      <h3 className="text-base font-semibold">Mon mot de passe</h3>
      <p className="mb-5 text-sm text-slate-400">Modifiez le mot de passe de votre propre compte.</p>
      <form onSubmit={onSubmit} className="grid max-w-3xl items-end gap-4 md:grid-cols-[1fr_1fr_auto]">
        <label className="block text-sm">
          <span className="text-slate-400">Mot de passe actuel</span>
          <input
            type="password"
            className={fieldClass}
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            required
          />
        </label>
        <label className="block text-sm">
          <span className="text-slate-400">Nouveau mot de passe</span>
          <input
            type="password"
            className={fieldClass}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            required
            minLength={8}
          />
        </label>
        <button type="submit" disabled={saving} className={primaryButton}>
          Mettre à jour
        </button>
      </form>
      {message && <p className={`mt-4 text-sm ${message.ok ? 'text-emerald-400' : 'text-red-400'}`}>{message.text}</p>}
    </section>
  );
}
