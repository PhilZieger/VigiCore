import { useEffect, useState } from 'react';
import { api, ApiError, type Camera, type PtzInfo } from '../api';

// Nouvel essai si la caméra n'a pas répondu (éteinte ou en cours de démarrage)
const RETRY_MS = 30_000;

// Caméras pilotables (PTZ) parmi celles affichées ; vide pour les comptes en lecture seule
export function usePtz(cameras: Camera[]): Record<number, PtzInfo | undefined> {
  const [infos, setInfos] = useState<Record<number, PtzInfo>>({});

  useEffect(() => {
    let active = true;
    const timers: number[] = [];
    const load = (id: number) => {
      api.ptzInfo(id).then(
        (info) => {
          if (active && info.supported) setInfos((prev) => ({ ...prev, [id]: info }));
        },
        (err) => {
          if (!active || (err instanceof ApiError && [401, 403, 404].includes(err.status))) return;
          timers.push(window.setTimeout(() => load(id), RETRY_MS));
        },
      );
    };
    cameras.forEach((c) => load(c.id));
    return () => {
      active = false;
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [cameras]);

  return infos;
}
