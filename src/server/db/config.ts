export interface MongoRuntimeConfig {
  mode: 'mongodb' | 'sqlite-fallback';
  uri: string | null;
  dbName: string;
}

const PLACEHOLDER_MARKERS = [
  '<db_username>',
  '<db_password>',
  '<username>',
  '<password>',
  '<cluster>',
  '<dbname>',
];

function extractUriDbName(uri: string): string | null {
  try {
    // Replace mongodb+srv:// with https:// solely to parse pathname reliably
    const normalized = uri.replace(/^mongodb(\+srv)?:\/\//i, 'https://');
    const parsed = new URL(normalized);
    const seg = parsed.pathname.replace(/^\/+/, '').split('/')[0]?.trim();
    return seg || null;
  } catch {
    return null;
  }
}

export function resolveMongoConfig(env: NodeJS.ProcessEnv = process.env): MongoRuntimeConfig {
  const rawUri = (env.MONGODB_URI || '').trim().replace(/^["']|["']$/g, '').trim();
  const rawDbName = (env.MONGODB_DB_NAME || '').trim().replace(/^["']|["']$/g, '').trim();

  if (!rawUri) {
    return { mode: 'sqlite-fallback', uri: null, dbName: rawDbName || 'npost' };
  }

  const lowerUri = rawUri.toLowerCase();
  const hasValidScheme =
    lowerUri.startsWith('mongodb+srv://') || lowerUri.startsWith('mongodb://');
  const hasPlaceholder = PLACEHOLDER_MARKERS.some((marker) => lowerUri.includes(marker));

  const dbName = rawDbName || extractUriDbName(rawUri) || 'npost';

  if (!hasValidScheme || hasPlaceholder) {
    return { mode: 'sqlite-fallback', uri: null, dbName };
  }

  return {
    mode: 'mongodb',
    uri: rawUri,
    dbName,
  };
}

export function extractCaseConflictDbName(err: unknown): string | null {
  const msg =
    err && typeof err === 'object' && 'message' in err
      ? String((err as { message: unknown }).message)
      : typeof err === 'string'
        ? err
        : '';
  const match = msg.match(/db already exists with different case[^[]*\[([^\]]+)\]/i);
  return match?.[1]?.trim() || null;
}

export function escapeMongoRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
