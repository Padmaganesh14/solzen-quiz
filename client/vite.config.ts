import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  server: {
    port: 5173,
    // Same-origin proxy keeps auth cookies first-party in development (mirrors the Vercel rewrite).
    proxy: {
      '/api': {
        target: process.env.VITE_DEV_API_TARGET ?? 'http://localhost:4000',
        changeOrigin: false,
        // When the API isn't running (or is restarting), answer like the API would instead of a bare 502.
        configure: (proxy) => {
          proxy.on('error', (err, _req, res) => {
            if (!('writeHead' in res) || res.headersSent || res.writableEnded) return;
            res.writeHead(503, { 'Content-Type': 'application/json' }).end(
              JSON.stringify({ error: { code: 'SERVER_UNAVAILABLE', message: `The API server is not reachable (${(err as NodeJS.ErrnoException).code ?? 'proxy error'}). Start it with \`npm run dev:server\` and check its terminal for startup errors.` } }),
            );
          });
        },
      },
    },
  },
  build: { sourcemap: false, chunkSizeWarningLimit: 900 },
});
