import crypto from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { getCollections } from '../db/database';
import { DEFAULT_ROLE_PERMISSIONS, hasPermission, resolveEnvAssignedRole } from '../core/rbac';
import { signSessionToken, verifySessionToken } from '../core/telegramAuth';
import { PermissionKey, ROLE_HIERARCHY, RoleName } from '../../shared/types';

// Derive a deterministic HMAC secret across serverless instances if SESSION_SECRET is unset
function resolveSessionSecret(): string {
  const explicit = (process.env.SESSION_SECRET || '').trim().replace(/^["']|["']$/g, '');
  if (explicit) return explicit;
  const fallbackSeed =
    (process.env.TELEGRAM_BOT_TOKEN || '').trim() ||
    (process.env.MONGODB_URI || '').trim();
  if (fallbackSeed) {
    return crypto.createHmac('sha256', 'npost-session-key-v1').update(fallbackSeed).digest('hex');
  }
  return crypto.randomBytes(32).toString('hex');
}

const RUNTIME_SESSION_SECRET = resolveSessionSecret();

export interface AuthenticatedContext {
  sessionId: string;
  userId: string;
  username: string;
  displayName: string;
  role: RoleName;
  permissions: PermissionKey[];
  timezone: string;
  status: 'ACTIVE' | 'SUSPENDED' | 'BANNED';
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthenticatedContext;
    }
  }
}

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void> | void
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export async function createSessionForUser(
  userId: string,
  authMethod: string
): Promise<{
  token: string;
  sessionId: string;
  expiresAt: string;
}> {
  const db = await getCollections();
  const sessionId = `ses_${crypto.randomUUID()}`;
  const expMs = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7 days
  const expiresAt = new Date(expMs).toISOString();

  await db.sessions.insertOne({
    _id: sessionId,
    userId,
    authMethod,
    revoked: false,
    expiresAt,
    createdAt: new Date().toISOString(),
  });

  const token = signSessionToken(
    { sid: sessionId, uid: userId, exp: expMs },
    RUNTIME_SESSION_SECRET
  );
  return { token, sessionId, expiresAt };
}

export async function resolveAuthFromHeader(
  authHeader: string | undefined
): Promise<AuthenticatedContext | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const payload = verifySessionToken(token, RUNTIME_SESSION_SECRET);
  if (!payload) return null;

  const db = await getCollections();
  const session = await db.sessions.findOne(
    { _id: payload.sid, userId: payload.uid },
    { projection: { _id: 1, revoked: 1, expiresAt: 1 } }
  );
  if (!session || session.revoked || new Date(session.expiresAt).getTime() <= Date.now()) {
    return null;
  }

  const user = await db.users.findOne(
    { _id: payload.uid },
    {
      projection: {
        _id: 1,
        telegramId: 1,
        username: 1,
        displayName: 1,
        role: 1,
        timezone: 1,
        status: 1,
      },
    }
  );
  if (!user) return null;

  const envRole = resolveEnvAssignedRole(user.telegramId);
  const effectiveRole: RoleName =
    envRole && ROLE_HIERARCHY[envRole] > ROLE_HIERARCHY[user.role] ? envRole : user.role;

  if (effectiveRole !== user.role) {
    await db.users.updateOne({ _id: user._id }, { $set: { role: effectiveRole } });
  }

  const [rolePermDoc, customPermDoc] = await Promise.all([
    db.role_permissions.findOne({ _id: effectiveRole }),
    db.user_custom_permissions.findOne({ _id: user._id }),
  ]);

  const mergedPerms = Array.from(
    new Set<PermissionKey>([
      ...(DEFAULT_ROLE_PERMISSIONS[effectiveRole] ?? []),
      ...(rolePermDoc?.permissions ?? []),
      ...(customPermDoc?.permissions ?? []),
    ])
  );

  return {
    sessionId: session._id,
    userId: user._id,
    username: user.username,
    displayName: user.displayName,
    role: effectiveRole,
    permissions: mergedPerms,
    timezone: user.timezone || 'UTC',
    status: user.status,
  };
}

export const requireAuth: RequestHandler = asyncHandler(async (req, res, next) => {
  const ctx = await resolveAuthFromHeader(req.headers.authorization);
  if (!ctx) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (ctx.status === 'BANNED') {
    res.status(403).json({ error: 'This account has been banned from NPost.' });
    return;
  }
  req.auth = ctx;
  next();
});

export function requireActiveAccount(req: Request, res: Response, next: NextFunction): void {
  if (!req.auth) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.auth.status === 'SUSPENDED') {
    res
      .status(403)
      .json({ error: 'Account is currently suspended from posting or transactions.' });
    return;
  }
  next();
}

export function requirePermission(permission: PermissionKey) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!hasPermission(req.auth.role, req.auth.permissions, permission)) {
      res.status(403).json({ error: `Missing required permission: ${permission}` });
      return;
    }
    next();
  };
}

export function requireElevatedStaff(req: Request, res: Response, next: NextFunction): void {
  if (!req.auth) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.auth.role === 'USER') {
    res.status(403).json({ error: 'Administrative privileges required.' });
    return;
  }
  next();
}

const rateBuckets = new Map<string, { count: number; resetAt: number }>();
const MAX_RATE_BUCKETS = 5000;

export function pruneExpiredRateBuckets(nowMs = Date.now()): number {
  let removed = 0;
  for (const [k, v] of rateBuckets.entries()) {
    if (v.resetAt <= nowMs) {
      rateBuckets.delete(k);
      removed += 1;
    }
  }
  return removed;
}

export function rateLimit(maxRequests: number, windowMs: number): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = `${req.auth?.userId ?? req.ip ?? 'anon'}:${req.baseUrl}${req.path}`;
    const now = Date.now();
    if (rateBuckets.size >= MAX_RATE_BUCKETS) {
      pruneExpiredRateBuckets(now);
      if (rateBuckets.size >= MAX_RATE_BUCKETS) {
        const oldestKey = rateBuckets.keys().next().value;
        if (oldestKey) rateBuckets.delete(oldestKey);
      }
    }

    const bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (bucket.count >= maxRequests) {
      res.status(429).json({ error: 'Too many requests. Please slow down.' });
      return;
    }
    bucket.count += 1;
    next();
  };
}
