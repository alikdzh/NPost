import 'dotenv/config';
import express from 'express';
import { getCollections, getDatabaseRuntimeInfo } from './db/database';
import { asyncHandler } from './middleware/auth';
import authRoutes from './routes/auth';
import socialRoutes from './routes/social';
import streakRoutes from './routes/streaks';
import economyRoutes from './routes/economy';
import telegramRoutes from './routes/telegram';
import adminRoutes from './routes/admin';

let cachedApp: express.Express | null = null;

/**
 * Creates the Express API application without binding a port or Vite dev server.
 * Shared by both the long-lived Node server (server.ts) and Vercel serverless (api/index.ts).
 */
export function createApiApp(): express.Express {
  if (cachedApp) return cachedApp;

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  // Ensure MongoDB (or preview fallback) is connected, indexed, and seeded before handling API routes
  app.use(
    '/api/v1',
    asyncHandler(async (_req, _res, next) => {
      await getCollections();
      next();
    })
  );

  // Healthcheck
  app.get('/api/v1/health', (_req, res) => {
    const dbInfo = getDatabaseRuntimeInfo();
    res.json({
      ok: true,
      service: 'npost-api',
      runtime: process.env.VERCEL ? 'vercel-serverless' : 'node-server',
      database: dbInfo.mode,
      dbName: dbInfo.dbName,
      timestamp: new Date().toISOString(),
    });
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
  app.use(
    (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      const name = err instanceof Error ? err.name : '';
      console.error('[npost-api] unhandled error:', msg);

      if (/bad auth|authentication failed/i.test(msg)) {
        res.status(503).json({
          error:
            'MongoDB authentication failed. Update MONGODB_URI in AI Studio Secrets / Vercel Env with your current Atlas Database Access password (remove any < > brackets around the password and URL-encode special characters).',
        });
        return;
      }

      if (name === 'MongoServerSelectionError' || /ServerSelectionError|ENOTFOUND|ETIMEDOUT/i.test(msg)) {
        res.status(503).json({
          error:
            'Unable to connect to MongoDB Atlas. Please check MONGODB_URI and Atlas Network Access (allow 0.0.0.0/0).',
        });
        return;
      }

      res.status(500).json({ error: 'Internal server error.' });
    }
  );

  cachedApp = app;
  return app;
}
