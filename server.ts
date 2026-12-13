import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { getDb } from './src/server/db/database';
import { realtimeHub } from './src/server/ws';
import authRoutes from './src/server/routes/auth';
import socialRoutes from './src/server/routes/social';
import streakRoutes from './src/server/routes/streaks';
import economyRoutes from './src/server/routes/economy';
import telegramRoutes from './src/server/routes/telegram';
import adminRoutes from './src/server/routes/admin';

async function startServer() {
  // Initialize SQLite database & seed data on boot
  getDb();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  // Healthcheck
  app.get('/api/v1/health', (_req, res) => {
    res.json({ ok: true, service: 'npost-api', timestamp: new Date().toISOString() });
  });

  // Versioned REST API
  app.use('/api/v1/auth', authRoutes);
  app.use('/api/v1', socialRoutes);
  app.use('/api/v1', streakRoutes);
  app.use('/api/v1', economyRoutes);
  app.use('/api/v1/telegram', telegramRoutes);
  app.use('/api/v1/admin', adminRoutes);

  // API 404 handler
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Centralized error handler
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[npost-api] unhandled error:', err);
    res.status(500).json({ error: 'Internal server error.' });
  });

  const server = http.createServer(app);
  realtimeHub.attach(server);

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const port = Number(process.env.PORT || 3000);
  server.listen(port, '0.0.0.0', () => {
    console.log(`NPost unified server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
