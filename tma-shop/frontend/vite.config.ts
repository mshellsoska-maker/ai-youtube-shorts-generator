import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const backend = process.env.BACKEND_URL ?? 'http://localhost:8000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // Tunnels (cloudflared, ngrok) open the dev server under their own host name.
    allowedHosts: true,
    proxy: { '/api': backend, '/webhooks': backend },
  },
});
