import { Onvif } from 'onvif';
import type { ProbeTarget } from './onvif.js';

export interface PtzCapabilities {
  panTilt: boolean;
  zoom: boolean;
  home: boolean;
}

export interface PtzCamera extends ProbeTarget {
  id: number;
  profile: string | null;
}

export interface PtzVelocity {
  pan: number;
  tilt: number;
  zoom: number;
}

export interface PtzSession {
  cam: Onvif;
  profileToken: string;
  caps: PtzCapabilities;
}

const SCHEMA = 'http://www.onvif.org/ver10/schema';

// Sans nouvelle commande du navigateur pendant ce délai, le serveur arrête la caméra
const AUTO_STOP_MS = 2500;
// Sécurité côté caméra, au cas où le serveur s'arrêterait pendant un mouvement
const MOVE_TIMEOUT_MS = 3000;
// Une caméra sans PTZ n'est pas réinterrogée avant ce délai
const UNSUPPORTED_TTL_MS = 5 * 60_000;

const sessions = new Map<number, { key: string; at: number; promise: Promise<PtzSession | null> }>();
const queues = new Map<number, Promise<unknown>>();
const stopTimers = new Map<number, NodeJS.Timeout>();

async function connect(camera: PtzCamera): Promise<PtzSession | null> {
  const cam = new Onvif({
    hostname: camera.host,
    port: camera.onvifPort,
    username: camera.username,
    password: camera.password,
    timeout: 8000,
  });
  await cam.connect();
  if (!cam.uri.ptz) return null;

  const profiles = (await cam.media.getProfiles()).filter((p) => p.PTZConfiguration);
  // Sur un appareil à plusieurs objectifs, on pilote celui affiché en direct
  const profile = profiles.find((p) => String(p.token) === camera.profile) ?? profiles[0];
  if (!profile) return null;

  const config = profile.PTZConfiguration!;
  let panTilt = Boolean(config.defaultContinuousPanTiltVelocitySpace);
  let zoom = Boolean(config.defaultContinuousZoomVelocitySpace);
  // Certaines caméras n'annoncent aucun espace de vitesse : on propose les deux
  if (!panTilt && !zoom) panTilt = zoom = true;

  const nodes = await cam.ptz.getNodes().catch(() => []);
  const node = nodes.find((n) => String(n?.token) === String(config.nodeToken));

  return {
    cam,
    profileToken: String(profile.token),
    caps: { panTilt, zoom, home: Boolean(node?.homeSupported) },
  };
}

// Connexion ONVIF réutilisée entre les commandes (null = pas de PTZ)
export function ptzSession(camera: PtzCamera): Promise<PtzSession | null> {
  const key = JSON.stringify([camera.host, camera.onvifPort, camera.username, camera.password, camera.profile]);
  const cached = sessions.get(camera.id);
  if (cached && cached.key === key && Date.now() < cached.at) return cached.promise;

  const entry = { key, at: Infinity, promise: connect(camera) };
  sessions.set(camera.id, entry);
  entry.promise.then(
    (session) => {
      if (!session) entry.at = Date.now() + UNSUPPORTED_TTL_MS;
    },
    () => {
      if (sessions.get(camera.id) === entry) sessions.delete(camera.id);
    },
  );
  return entry.promise;
}

// Les commandes d'une caméra sont exécutées dans l'ordre : un arrêt ne peut pas doubler un mouvement
export function ptzRun<T>(camera: PtzCamera, command: (session: PtzSession) => Promise<T>): Promise<T> {
  const job = (queues.get(camera.id) ?? Promise.resolve()).then(async () => {
    const session = await ptzSession(camera);
    if (!session) throw new Error('Cette caméra ne gère pas le PTZ');
    try {
      return await command(session);
    } catch (err) {
      // Reconnexion à la prochaine commande (caméra redémarrée, par exemple)
      sessions.delete(camera.id);
      throw err;
    }
  });
  queues.set(
    camera.id,
    job.catch(() => undefined),
  );
  return job;
}

/*
 * Requête construite ici : la bibliothèque n'indique pas l'espace de noms de PanTilt et Zoom,
 * et les caméras strictes répondent alors « HTTP 400 ». Seuls les axes en mouvement sont envoyés.
 */
async function continuousMove({ cam, profileToken, caps }: PtzSession, v: PtzVelocity): Promise<void> {
  const velocity = {
    ...(caps.panTilt && (v.pan || v.tilt) && { PanTilt: { $: { xmlns: SCHEMA, x: v.pan, y: v.tilt } } }),
    ...(caps.zoom && v.zoom && { Zoom: { $: { xmlns: SCHEMA, x: v.zoom } } }),
  };
  const send = (timeout?: string) =>
    cam.ptz.request({
      ContinuousMove: { ProfileToken: profileToken, Velocity: velocity, ...(timeout && { Timeout: timeout }) },
    });
  try {
    await send(`PT${MOVE_TIMEOUT_MS / 1000}S`);
  } catch {
    // Quelques caméras refusent le paramètre de durée
    await send();
  }
}

export async function ptzMove(camera: PtzCamera, v: PtzVelocity): Promise<void> {
  clearTimeout(stopTimers.get(camera.id));
  try {
    await ptzRun(camera, (session) => continuousMove(session, v));
  } finally {
    clearTimeout(stopTimers.get(camera.id));
    stopTimers.set(
      camera.id,
      setTimeout(() => void ptzStop(camera).catch(() => undefined), AUTO_STOP_MS),
    );
  }
}

export async function ptzStop(camera: PtzCamera): Promise<void> {
  clearTimeout(stopTimers.get(camera.id));
  const stop = () => ptzRun(camera, ({ cam, profileToken }) => cam.ptz.stop({ profileToken }));
  // Un arrêt perdu laisserait la caméra tourner : on insiste une fois
  await stop().catch(stop);
}
