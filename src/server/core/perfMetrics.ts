import type { NextFunction, Request, Response } from 'express';
import { getCacheStats } from './cache';

const MAX_SAMPLES = 500;
const MAX_ROUTE_BUCKETS = 60;
const SLOW_DB_THRESHOLD_MS = 100;

interface RouteBucket {
  route: string;
  count: number;
  errors: number;
  latenciesMs: number[];
}

export interface ClientVitalsSample {
  route: string;
  lcpMs?: number;
  inpMs?: number;
  cls?: number;
  ttfbMs?: number;
  domContentLoadedMs?: number;
  loadEventMs?: number;
  jsTransferKb?: number;
  deviceMemoryGb?: number;
  recordedAt: string;
}

const apiLatenciesMs: number[] = [];
const dbLatenciesMs: number[] = [];
const routeBuckets = new Map<string, RouteBucket>();
const clientVitalsSamples: ClientVitalsSample[] = [];

let totalApiRequests = 0;
let totalApiErrors = 0;
let totalDbQueries = 0;
let totalSlowDbQueries = 0;

function pushBounded(arr: number[], value: number, max = MAX_SAMPLES): void {
  if (arr.length >= max) {
    arr.shift();
  }
  arr.push(value);
}

export function computePercentile(sortedAsc: ReadonlyArray<number>, p: number): number {
  if (sortedAsc.length === 0) return 0;
  const clamped = Math.min(100, Math.max(0, p));
  const idx = Math.ceil((clamped / 100) * sortedAsc.length) - 1;
  return Math.round(sortedAsc[Math.max(0, Math.min(sortedAsc.length - 1, idx))] * 100) / 100;
}

export function summarizeLatencySamples(samples: ReadonlyArray<number>): {
  count: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
} {
  if (samples.length === 0) {
    return { count: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0, maxMs: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    avgMs: Math.round((sum / sorted.length) * 100) / 100,
    p50Ms: computePercentile(sorted, 50),
    p95Ms: computePercentile(sorted, 95),
    p99Ms: computePercentile(sorted, 99),
    maxMs: Math.round(sorted[sorted.length - 1] * 100) / 100,
  };
}

export function normalizeMetricsRoute(method: string, pathStr: string): string {
  const clean = pathStr.split('?')[0] || '/';
  const normalized = clean
    .replace(/\/med_[A-Za-z0-9_-]+/g, '/:mediaId')
    .replace(/\/(p|u|c|n|fs|cs|gs|wtx|inv|rep|aud)_[A-Za-z0-9_-]+/g, '/:id')
    .replace(/\/profiles\/[^/]+/g, '/profiles/:username')
    .replace(/\/mutes\/[^/]+/g, '/mutes/:userId')
    .replace(/\/blocks\/[^/]+/g, '/blocks/:userId')
    .replace(/\/follows\/[^/]+/g, '/follows/:userId');
  return `${method.toUpperCase()} ${normalized}`;
}

export function recordApiLatency(
  method: string,
  pathStr: string,
  durationMs: number,
  statusCode: number
): void {
  const rounded = Math.max(0, Math.round(durationMs * 100) / 100);
  totalApiRequests += 1;
  const isError = statusCode >= 500;
  if (isError) totalApiErrors += 1;

  pushBounded(apiLatenciesMs, rounded);

  const key = normalizeMetricsRoute(method, pathStr);
  let bucket = routeBuckets.get(key);
  if (!bucket) {
    if (routeBuckets.size >= MAX_ROUTE_BUCKETS) {
      const oldestKey = routeBuckets.keys().next().value;
      if (oldestKey) routeBuckets.delete(oldestKey);
    }
    bucket = { route: key, count: 0, errors: 0, latenciesMs: [] };
    routeBuckets.set(key, bucket);
  }
  bucket.count += 1;
  if (isError) bucket.errors += 1;
  pushBounded(bucket.latenciesMs, rounded, 150);
}

export function recordDbLatency(durationMs: number): void {
  const rounded = Math.max(0, Math.round(durationMs * 100) / 100);
  totalDbQueries += 1;
  if (rounded >= SLOW_DB_THRESHOLD_MS) {
    totalSlowDbQueries += 1;
  }
  pushBounded(dbLatenciesMs, rounded);
}

export function recordClientVitals(sample: Omit<ClientVitalsSample, 'recordedAt'>): void {
  if (clientVitalsSamples.length >= 200) {
    clientVitalsSamples.shift();
  }
  clientVitalsSamples.push({
    ...sample,
    recordedAt: new Date().toISOString(),
  });
}

export function apiPerformanceMiddleware(req: Request, res: Response, next: NextFunction): void {
  const startNs = process.hrtime.bigint();
  const originalSend = res.send.bind(res);
  let serverTimingWritten = false;

  res.send = ((body?: unknown) => {
    if (!serverTimingWritten && !res.headersSent) {
      serverTimingWritten = true;
      const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
      res.setHeader('Server-Timing', `app;dur=${elapsedMs.toFixed(2)}`);
    }
    return originalSend(body);
  }) as Response['send'];

  res.on('finish', () => {
    const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
    const reqPath = `${req.baseUrl || ''}${req.path || req.originalUrl || '/'}`;
    recordApiLatency(req.method, reqPath, elapsedMs, res.statusCode);
  });

  next();
}

export function getPerformanceSnapshot() {
  const mem = process.memoryUsage();
  const apiSummary = summarizeLatencySamples(apiLatenciesMs);
  const dbSummary = summarizeLatencySamples(dbLatenciesMs);

  const topRoutes = Array.from(routeBuckets.values())
    .map((b) => ({
      route: b.route,
      requests: b.count,
      errors: b.errors,
      ...summarizeLatencySamples(b.latenciesMs),
    }))
    .sort((a, b) => b.requests - a.requests)
    .slice(0, 15);

  const lcps = clientVitalsSamples.map((s) => s.lcpMs).filter((v): v is number => typeof v === 'number');
  const inps = clientVitalsSamples.map((s) => s.inpMs).filter((v): v is number => typeof v === 'number');
  const ttfbs = clientVitalsSamples.map((s) => s.ttfbMs).filter((v): v is number => typeof v === 'number');
  const loads = clientVitalsSamples
    .map((s) => s.loadEventMs)
    .filter((v): v is number => typeof v === 'number');
  const clss = clientVitalsSamples.map((s) => s.cls).filter((v): v is number => typeof v === 'number');

  return {
    generatedAt: new Date().toISOString(),
    api: {
      totalRequests: totalApiRequests,
      totalErrors: totalApiErrors,
      errorRatePercent:
        totalApiRequests > 0
          ? Math.round((totalApiErrors / totalApiRequests) * 10000) / 100
          : 0,
      ...apiSummary,
      topRoutes,
    },
    database: {
      totalQueries: totalDbQueries,
      slowQueries: totalSlowDbQueries,
      ...dbSummary,
    },
    cache: getCacheStats(),
    memory: {
      rssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / (1024 * 1024)) * 10) / 10,
      heapTotalMb: Math.round((mem.heapTotal / (1024 * 1024)) * 10) / 10,
      externalMb: Math.round((mem.external / (1024 * 1024)) * 10) / 10,
    },
    webVitals: {
      sampleCount: clientVitalsSamples.length,
      lcp: summarizeLatencySamples(lcps),
      inp: summarizeLatencySamples(inps),
      ttfb: summarizeLatencySamples(ttfbs),
      loadEvent: summarizeLatencySamples(loads),
      avgCls:
        clss.length > 0
          ? Math.round((clss.reduce((a, b) => a + b, 0) / clss.length) * 1000) / 1000
          : 0,
    },
  };
}

export function resetPerformanceMetricsForTests(): void {
  apiLatenciesMs.length = 0;
  dbLatenciesMs.length = 0;
  routeBuckets.clear();
  clientVitalsSamples.length = 0;
  totalApiRequests = 0;
  totalApiErrors = 0;
  totalDbQueries = 0;
  totalSlowDbQueries = 0;
}
