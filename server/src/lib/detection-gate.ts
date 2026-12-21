// Porte d'enregistrement sur détection : ouverte pendant POST_ROLL_MS après la dernière détection
export const POST_ROLL_MS = 15_000;

const lastDetection = new Map<number, number>();
let onOpen: ((cameraId: number) => void) | null = null;

// Appelé à l'ouverture de la porte pour démarrer l'enregistrement sans attendre la prochaine synchronisation
export function setGateListener(listener: (cameraId: number) => void) {
  onOpen = listener;
}

export function isGateOpen(cameraId: number): boolean {
  const at = lastDetection.get(cameraId);
  return at !== undefined && Date.now() - at <= POST_ROLL_MS;
}

export function markDetection(cameraId: number) {
  const wasOpen = isGateOpen(cameraId);
  lastDetection.set(cameraId, Date.now());
  if (!wasOpen) onOpen?.(cameraId);
}
