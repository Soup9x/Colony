import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// In dev, the UI runs on Vite (5173) and proxies the API (and later the WebSocket)
// to the core. COLONY_DEV_API overrides where the core is.
const api = process.env.COLONY_DEV_API ?? 'http://localhost:8080';

export default defineConfig({
  plugins: [react()],
  // Use the SDK's TypeScript sources directly (no SDK build step for the web).
  resolve: { conditions: ['colony-source'] },
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': { target: api, ws: true },
      '/healthz': api,
      '/readyz': api,
    },
  },
  // ~200 KB gzipped for the shell (React, router, query, i18n) is fine for a LAN app.
  build: { outDir: 'dist', sourcemap: true, chunkSizeWarningLimit: 800 },
  test: { environment: 'jsdom' },
});
