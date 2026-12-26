import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // Accessible depuis les autres appareils du réseau local (téléphone, tablette)
    host: true,
    // Les appels /api sont redirigés vers le serveur Fastify (cookies même origine)
    // Proxy WebSocket (direct basse latence) : sans ws, le lecteur retombe sur HLS
    proxy: { '/api': { target: 'http://127.0.0.1:4000', ws: true, xfwd: true } },
  },
});
