// Limite des essais de connexion, en mémoire (remise à zéro au redémarrage du serveur)
const WINDOW_MS = 15 * 60_000;
export const MAX_PER_ACCOUNT = 5; // par adresse IP et identifiant
const MAX_PER_IP = 20; // par adresse IP, tous identifiants confondus

interface Entry {
  count: number;
  resetAt: number;
}

const entries = new Map<string, Entry>();

function read(key: string, now: number): Entry | undefined {
  const entry = entries.get(key);
  if (entry && entry.resetAt <= now) {
    entries.delete(key);
    return undefined;
  }
  return entry;
}

function add(key: string, max: number, now: number): number {
  const entry = read(key, now) ?? { count: 0, resetAt: now + WINDOW_MS };
  entry.count++;
  // Le blocage dure 15 minutes à partir du dernier essai autorisé
  if (entry.count === max) entry.resetAt = now + WINDOW_MS;
  entries.set(key, entry);
  return entry.count;
}

const accountKey = (ip: string, username: string) => `${ip} ${username.toLowerCase()}`;

// À appeler avant de vérifier le mot de passe : l'essai est compté tout de suite, pour que des requêtes
// simultanées ne contournent pas la limite. Renvoie le temps de blocage, ou le nombre d'essais restants.
export function registerAttempt(ip: string, username: string): { retryAfterMs: number } | { remaining: number } {
  const now = Date.now();
  if (entries.size > 1_000) for (const key of entries.keys()) read(key, now);
  const account = accountKey(ip, username);
  const blocked = [
    { entry: read(account, now), max: MAX_PER_ACCOUNT },
    { entry: read(ip, now), max: MAX_PER_IP },
  ].flatMap(({ entry, max }) => (entry && entry.count >= max ? [entry.resetAt - now] : []));
  if (blocked.length) return { retryAfterMs: Math.max(...blocked) };
  const perAccount = add(account, MAX_PER_ACCOUNT, now);
  const perIp = add(ip, MAX_PER_IP, now);
  return { remaining: Math.min(MAX_PER_ACCOUNT - perAccount, MAX_PER_IP - perIp) };
}

// Connexion réussie : le compte repart à zéro et l'essai n'est pas retenu contre l'adresse IP
export function registerSuccess(ip: string, username: string): void {
  entries.delete(accountKey(ip, username));
  const entry = entries.get(ip);
  if (entry) entry.count--;
}
