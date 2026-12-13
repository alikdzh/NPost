import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { getDb } from '../db/database';
import { hasPermission } from '../core/rbac';
import { signSessionToken, verifySessionToken } from '../core/telegramAuth';
import { PermissionKey, RoleName } from '../../shared/types';

// In-memory runtime fallback if SESSION_SECRET is unset
const RUNTIME_SESSION_SECRET =
  process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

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

export function createSessionForUser(userId: string, authMethod: string): {
  token: string;
  sessionId: string;
  expiresAt: string;
} {
  const db = getDb();
  const sessionId = `ses_${crypto.randomUUID()}`;
  const expMs = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7 days
  const expiresAt = new Date(expMs).toISOString();

  db.prepare(
    'INSERT INTO sessions (id, user_id, auth_method, expires_at) VALUES (?, ?, ?, ?)'
  ).run(sessionId, userId, authMethod, expiresAt);

  const token = signSessionToken({ sid: sessionId, uid: userId, exp: expMs }, RUNTIME_SESSION_SECRET);
  return { token, sessionId, expiresAt };
}

export function resolveAuthFromHeader(authHeader: string | undefined): AuthenticatedContext | null {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const payload = verifySessionToken(token, RUNTIME_SESSION_SECRET);
  if (!payload) return null;

  const db = getDb();
  const row = db
    .prepare(
      `SELECT s.id as session_id, s.revoked, s.expires_at,
              u.id as user_id, u.username, u.display_name, u.role, u.status, u.timezone
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.id = ? AND u.id = ?`
    )
    .get(payload.sid, payload.uid) as
    | {
        session_id: string;
        revoked: number;
        expires_at: string;
        user_id: string;
        username: string;
        display_name: string;
        role: RoleName;
        status: 'ACTIVE' | 'SUSPENDED' | 'BANNED';
        timezone: string;
      }
    | undefined;

  if (!row || row.revoked === 1 || new Date(row.expires_at).getTime() <= Date.now()) {
    return null;
  }

  const rolePerms = db
    .prepare('SELECT permission FROM role_permissions WHERE role = ?')
    .all(row.role) as { permission: PermissionKey }[];
  const customPerms = db
    .prepare('SELECT permission FROM user_custom_permissions WHERE user_id = ?')
    .all(row.user_id) as { permission: PermissionKey }[];

  const mergedPerms = Array.from(
    new Set<PermissionKey>([
      ...rolePerms.map((r) => r.permission),
      ...customPerms.map((c) => c.permission),
    ])
  );

  return {
    sessionId: row.session_id,
    userId: row.user_id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    permissions: mergedPerms,
    timezone: row.timezone || 'UTC',
    status: row.status,
  };
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const ctx = resolveAuthFromHeader(req.headers.authorization);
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
}

export function requireActiveAccount(req: Request, res: Response, next: NextFunction): void {
  if (!req.auth) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.auth.status === 'SUSPENDED') {
    res.status(403).json({ error: 'Account is currently suspended from posting or transactions.' });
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

export function rateLimit(maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = `${req.auth?.userId ?? req.ip ?? 'anon'}:${req.baseUrl}${req.path}`;
    const now = Date.now();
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
