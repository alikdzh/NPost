/**
 * Two-tier cache service:
 * - L1: Bounded in-memory LRU + TTL cache (fast, zero network hop, always available)
 * - L2 (optional): Upstash Redis REST API when UPSTASH_REDIS_REST_URL & UPSTASH_REDIS_REST_TOKEN are set
 */

interface CacheEntry {
  value: unknown;
  expiresAt: number;
}

const MAX_L1_ENTRIES = 600;
const l1Store = new Map<string, CacheEntry>();

let totalHits = 0;
let totalMisses = 0;

function getRedisRestConfig(): { url: string; token: string } | null {
  const url = (process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (!url || !token) return null;
  return { url, token };
}

function l1Set(key: string, value: unknown, ttlSeconds: number): void {
  if (l1Store.has(key)) {
    l1Store.delete(key);
  } else if (l1Store.size >= MAX_L1_ENTRIES) {
    const oldestKey = l1Store.keys().next().value;
    if (oldestKey !== undefined) {
      l1Store.delete(oldestKey);
    }
  }
  l1Store.set(key, {
    value,
    expiresAt: Date.now() + Math.max(1, ttlSeconds) * 1000,
  });
}

function l1Get<T>(key: string): T | undefined {
  const entry = l1Store.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    l1Store.delete(key);
    return undefined;
  }
  // Refresh LRU recency
  l1Store.delete(key);
  l1Store.set(key, entry);
  return entry.value as T;
}

async function redisCommand(args: Array<string | number>): Promise<unknown> {
  const cfg = getRedisRestConfig();
  if (!cfg) return null;
  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { result?: unknown };
    return json.result ?? null;
  } catch {
    return null;
  }
}

export async function cacheGet<T>(key: string): Promise<T | null> {
  const l1 = l1Get<T>(key);
  if (l1 !== undefined) {
    totalHits += 1;
    return l1;
  }

  const cfg = getRedisRestConfig();
  if (cfg) {
    const raw = await redisCommand(['GET', key]);
    if (typeof raw === 'string' && raw.length > 0) {
      try {
        const parsed = JSON.parse(raw) as T;
        // Short L1 backfill (max 15s) to absorb bursts without long staleness
        l1Set(key, parsed, 15);
        totalHits += 1;
        return parsed;
      } catch {
        // Ignore malformed cache payloads
      }
    }
  }

  totalMisses += 1;
  return null;
}

export async function cacheSet<T>(key: string, value: T, ttlSeconds = 30): Promise<void> {
  l1Set(key, value, ttlSeconds);
  const cfg = getRedisRestConfig();
  if (cfg) {
    try {
      const serialized = JSON.stringify(value);
      await redisCommand(['SET', key, serialized, 'EX', Math.max(1, Math.round(ttlSeconds))]);
    } catch {
      // Ignore Redis write errors; L1 remains warm
    }
  }
}

export async function cacheDel(...keys: string[]): Promise<void> {
  const validKeys = keys.filter(Boolean);
  if (validKeys.length === 0) return;

  for (const key of validKeys) {
    l1Store.delete(key);
  }
  const cfg = getRedisRestConfig();
  if (cfg) {
    await redisCommand(['DEL', ...validKeys]);
  }
}

export async function cacheDelByPrefix(prefix: string): Promise<void> {
  if (!prefix) return;
  const matchedL1: string[] = [];
  for (const key of l1Store.keys()) {
    if (key.startsWith(prefix)) {
      matchedL1.push(key);
    }
  }
  for (const key of matchedL1) {
    l1Store.delete(key);
  }

  const cfg = getRedisRestConfig();
  if (cfg) {
    const keysRes = await redisCommand(['KEYS', `${prefix}*`]);
    if (Array.isArray(keysRes) && keysRes.length > 0) {
      await redisCommand(['DEL', ...keysRes.map(String)]);
    }
  }
}

export async function cacheGetOrSet<T>(
  key: string,
  ttlSeconds: number,
  loader: () => Promise<T>
): Promise<T> {
  const cached = await cacheGet<T>(key);
  if (cached !== null) return cached;
  const fresh = await loader();
  await cacheSet(key, fresh, ttlSeconds);
  return fresh;
}

export function getCacheStats(): {
  backend: 'upstash-redis+l1' | 'memory-lru';
  entries: number;
  maxEntries: number;
  hits: number;
  misses: number;
  hitRatePercent: number;
} {
  const total = totalHits + totalMisses;
  return {
    backend: getRedisRestConfig() ? 'upstash-redis+l1' : 'memory-lru',
    entries: l1Store.size,
    maxEntries: MAX_L1_ENTRIES,
    hits: totalHits,
    misses: totalMisses,
    hitRatePercent: total > 0 ? Math.round((totalHits / total) * 1000) / 10 : 100,
  };
}

export function clearCacheForTests(): void {
  l1Store.clear();
  totalHits = 0;
  totalMisses = 0;
}
