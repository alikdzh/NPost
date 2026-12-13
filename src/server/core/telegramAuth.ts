import crypto from 'node:crypto';

export interface TelegramInitUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
  is_premium?: boolean;
  language_code?: string;
}

export interface VerifiedInitData {
  valid: boolean;
  reason?: string;
  authDate?: number;
  user?: TelegramInitUser;
  queryId?: string;
}

/**
 * Verifies Telegram Mini App `initData` using Telegram's official HMAC-SHA256 algorithm:
 * 1. Parse URLSearchParams
 * 2. Extract `hash` and sort remaining key=value pairs alphabetically joined by `\n`
 * 3. Compute secretKey = HMAC_SHA256("WebAppData", botToken)
 * 4. Compute expectedHash = HMAC_SHA256(secretKey, dataCheckString) in hex
 * 5. Compare with timingSafeEqual and validate `auth_date` freshness
 */
export function verifyTelegramInitData(
  initDataRaw: string,
  botToken: string,
  options?: { maxAgeSeconds?: number; nowSeconds?: number }
): VerifiedInitData {
  if (!initDataRaw || !botToken) {
    return { valid: false, reason: 'Missing Telegram initData or bot token.' };
  }

  const params = new URLSearchParams(initDataRaw);
  const hash = params.get('hash');
  if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) {
    return { valid: false, reason: 'Malformed or missing Telegram hash.' };
  }

  params.delete('hash');
  const pairs: string[] = [];
  for (const [key, value] of Array.from(params.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    pairs.push(`${key}=${value}`);
  }
  const dataCheckString = pairs.join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expectedHex = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  const providedBuf = Buffer.from(hash.toLowerCase(), 'hex');
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'hex');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { valid: false, reason: 'Invalid Telegram signature.' };
  }

  const authDate = Number(params.get('auth_date') ?? '0');
  const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxAgeSeconds = options?.maxAgeSeconds ?? 86400; // 24 hours
  if (!Number.isFinite(authDate) || authDate <= 0 || nowSeconds - authDate > maxAgeSeconds) {
    return { valid: false, reason: 'Expired Telegram authentication data.' };
  }

  const userRaw = params.get('user');
  if (!userRaw) {
    return { valid: false, reason: 'Missing user payload in Telegram initData.' };
  }

  try {
    const parsedUser = JSON.parse(userRaw) as TelegramInitUser;
    if (!parsedUser.id || !parsedUser.first_name) {
      return { valid: false, reason: 'Incomplete Telegram user object.' };
    }
    return {
      valid: true,
      authDate,
      user: parsedUser,
      queryId: params.get('query_id') ?? undefined,
    };
  } catch {
    return { valid: false, reason: 'Corrupted Telegram user JSON.' };
  }
}

export interface SessionPayload {
  sid: string;
  uid: string;
  exp: number;
}

export function signSessionToken(payload: SessionPayload, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(
  token: string,
  secret: string,
  nowMs: number = Date.now()
): SessionPayload | null {
  if (!token || !secret) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;

  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.sid || !parsed.uid || typeof parsed.exp !== 'number') {
      return null;
    }
    if (parsed.exp <= nowMs) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
