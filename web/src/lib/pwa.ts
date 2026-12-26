import { useEffect, useState } from 'react';

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
}

let installEvent: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const setInstallEvent = (event: InstallPromptEvent | null) => {
  installEvent = event;
  listeners.forEach((notify) => notify());
};

// Appelé au démarrage : l'événement d'installation peut arriver avant l'affichage du menu
export function initPwa() {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    setInstallEvent(event as InstallPromptEvent);
  });
  window.addEventListener('appinstalled', () => setInstallEvent(null));
  // Disponible seulement en HTTPS (ou localhost) et hors serveur de développement
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  }
}

// Fonction d'installation si le navigateur la propose, sinon null
export function useInstallApp(): (() => void) | null {
  const [event, setEvent] = useState(installEvent);
  useEffect(() => {
    const update = () => setEvent(installEvent);
    listeners.add(update);
    update();
    return () => {
      listeners.delete(update);
    };
  }, []);
  if (!event) return null;
  return () => {
    void event.prompt();
    setInstallEvent(null);
  };
}
