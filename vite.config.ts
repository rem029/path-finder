import { defineConfig, type Plugin } from 'vite';
import { getRequestListener } from '@hono/node-server';
import { app } from './server/api.ts';

const PORT = 3025;

/** Mounts the Hono API inside the Vite dev server, so one process serves everything. */
function apiPlugin(): Plugin {
  const listener = getRequestListener(app.fetch);
  return {
    name: 'path-finder-api',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith('/api/')) return listener(req, res);
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [apiPlugin()],
  server: {
    host: true,
    port: PORT,
    strictPort: true,
    allowedHosts: ['c.app.rem029.com', '.c.app.rem029.com'],
    // Served through Coolify's TLS proxy, so the HMR socket must use 443.
    hmr: { clientPort: 443, protocol: 'wss' },
  },
  preview: { host: true, port: PORT, strictPort: true },
});
