import 'dotenv/config';
import express from 'express';
import { z } from 'zod';
import { getCollections, getDatabaseRuntimeInfo } from './db/database';
import { recordClientVitals } from './core/perfMetrics';
import { apiPerformanceMiddleware } from './core/perfMetrics';
import { responseCompressionMiddleware } from './middleware/compression';
import { asyncHandler, rateLimit } from './middleware/auth';
import authRoutes from './routes/auth';
import socialRoutes from './routes/social';
import streakRoutes from './routes/streaks';
import economyRoutes from './routes/economy';
import telegramRoutes from './routes/telegram';
import adminRoutes from './routes/admin';

let cachedApp: express.Express | null = null;

const clientVitalsSchema = z.object({
  route: z.string().max(120),
  lcpMs: z.number().min(0).max(120_000).optional(),
  inpMs: z.number().min(0).max(60_000).optional(),
  cls: z.number().min(0).max(20).optional(),
  ttfbMs: z.number().min(0).max(60_000).optional(),
  domContentLoadedMs: z.number().min(0).max(120_000).optional(),
  loadEventMs: z.number().min(0).max(120_000).optional(),
  jsTransferKb: z.number().min(0).max(50_000).optional(),
  deviceMemoryGb: z.number().min(0).max(256).optional(),
});

/**
 * Creates the Express API application without binding a port or Vite dev server.
 * Shared by both the long-lived Node server (server.ts) and Vercel serverless (api/index.ts).
 */
export function createApiApp(): express.Express {
  if (cachedApp) return cachedApp;

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(responseCompressionMiddleware);
  app.use('/api/v1', apiPerformanceMiddleware);
  app.use(express.json({ limit: '4mb' }));

  // Lightweight client Core Web Vitals ingestion (zero DB overhead, bounded ring buffer)
  app.post('/api/v1/metrics/vitals', rateLimit(60, 60_000), (req, res) => {
    const parsed = clientVitalsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(204).end();
      return;
    }
    recordClientVitals(parsed.data);
    res.status(204).end();
  });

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
