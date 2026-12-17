import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { app as api } from './api.ts';

const port = Number(process.env.PORT ?? 3025);
const root = new Hono();
root.all('/api/*', (c) => api.fetch(c.req.raw));
root.use('/*', serveStatic({ root: './dist' }));
root.get('*', serveStatic({ path: './dist/index.html' }));

serve({ fetch: root.fetch, port, hostname: '0.0.0.0' }, () =>
  console.log(`Path finder listening on :${port}`),
);
