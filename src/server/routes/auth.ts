import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getDb, withTransaction } from '../db/database';
import { getFullUserProfile } from '../db/queries';
import { verifyTelegramInitData } from '../core/telegramAuth';
import {
  isAllowedProfileMediaUrl,
  parseAndValidateImageDataUrl,
  resolveTelegramLoginAvatarUpdate,
} from '../core/mediaValidation';
import { createSessionForUser, rateLimit, requireAuth } from '../middleware/auth';

const router = Router();

const telegramAuthSchema = z.object({
  initData: z.string().min(10),
  timezone: z.string().max(64).optional(),
});

async function fetchTelegramBotAvatarDataUrl(
  tgId: string,
  botToken: string
): Promise<string | null> {
  try {
    const photosRes = await fetch(
      `https://api.telegram.org/bot${botToken}/getUserProfilePhotos?user_id=${encodeURIComponent(tgId)}&limit=1`,
      { signal: AbortSignal.timeout(3000) }
    );
    if (!photosRes.ok) return null;
    const photosJson = (await photosRes.json()) as {
      ok?: boolean;
      result?: { total_count?: number; photos?: Array<Array<{ file_id: string }>> };
    };
    const sizes = photosJson.result?.photos?.[0];
    const fileId = sizes?.[sizes.length - 1]?.file_id;
    if (!fileId) return null;

    const fileRes = await fetch(
      `https://api.telegram.org/bot${botToken}/getFile?file_id=${encodeURIComponent(fileId)}`,
      { signal: AbortSignal.timeout(3000) }
    );
    if (!fileRes.ok) return null;
    const fileJson = (await fileRes.json()) as {
      ok?: boolean;
      result?: { file_path?: string };
    };
    const filePath = fileJson.result?.file_path;
    if (!filePath || filePath.includes('..')) return null;

    const imgRes = await fetch(`https://api.telegram.org/file/bot${botToken}/${filePath}`, {
      signal: AbortSignal.timeout(4000),
    });
    if (!imgRes.ok) return null;
    const contentType = (imgRes.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
    const buf = Buffer.from(await imgRes.arrayBuffer());
    const dataUrl = `data:${contentType};base64,${buf.toString('base64')}`;
    const validated = parseAndValidateImageDataUrl(dataUrl, 2 * 1024 * 1024);
    return validated.ok ? dataUrl : null;
  } catch {
    return null;
  }
}

router.post('/telegram', rateLimit(30, 60_000), async (req, res) => {
  const parsed = telegramAuthSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid Telegram auth payload.' });
    return;
  }

  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) {
    res.status(503).json({
      error: 'TELEGRAM_BOT_TOKEN is not configured on the server.',
    });
    return;
  }

  const verified = verifyTelegramInitData(parsed.data.initData, botToken);
  if (!verified.valid || !verified.user) {
    res.status(401).json({ error: verified.reason ?? 'Invalid Telegram signature.' });
    return;
  }

  const tgUser = verified.user;
  const tgId = String(tgUser.id);
  const db = getDb();

  let incomingPhotoUrl =
    tgUser.photo_url && isAllowedProfileMediaUrl(tgUser.photo_url) ? tgUser.photo_url : null;

  let userRow = db
    .prepare('SELECT id, status, avatar_url, telegram_photo_url FROM users WHERE telegram_id = ?')
    .get(tgId) as
    | { id: string; status: string; avatar_url: string | null; telegram_photo_url: string | null }
    | undefined;

  if (!userRow) {
    const newId = `u_${crypto.randomUUID().slice(0, 10)}`;
    const baseUsername = (tgUser.username || `tg_${tgId}`).toLowerCase().replace(/[^a-z0-9_]/g, '');
    const displayName = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ');
    const initials = displayName.slice(0, 1).toUpperCase() || 'N';

    let botImage: { mimeType: string; buffer: Buffer } | null = null;
    if (!incomingPhotoUrl) {
      const botDataUrl = await fetchTelegramBotAvatarDataUrl(tgId, botToken);
      if (botDataUrl) {
        const parsedImg = parseAndValidateImageDataUrl(botDataUrl, 2 * 1024 * 1024);
        if (parsedImg.ok) {
          botImage = { mimeType: parsedImg.mimeType, buffer: parsedImg.buffer };
        }
      }
    }

    withTransaction((tx) => {
      tx.prepare(
        `INSERT INTO users (
          id, telegram_id, username, display_name, avatar_initials, avatar_color,
          avatar_url, telegram_photo_url, telegram_verified, role, timezone
        ) VALUES (?, ?, ?, ?, ?, 'from-[#8B35F5] to-[#B14AFF]', ?, ?, ?, 'USER', ?)`
      ).run(
        newId,
        tgId,
        baseUsername,
        displayName,
        initials,
        incomingPhotoUrl,
        incomingPhotoUrl,
        tgUser.is_premium ? 1 : 0,
        parsed.data.timezone || 'UTC'
      );

      if (botImage) {
        const mediaId = `med_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        tx.prepare(
          'INSERT INTO media_assets (id, user_id, kind, mime_type, data, byte_size) VALUES (?, ?, ?, ?, ?, ?)'
        ).run(mediaId, newId, 'telegram_avatar', botImage.mimeType, botImage.buffer, botImage.buffer.length);
        const mediaUrl = `/api/v1/media/${mediaId}`;
        tx.prepare('UPDATE users SET avatar_url = ?, telegram_photo_url = ? WHERE id = ?').run(
          mediaUrl,
          mediaUrl,
          newId
        );
        incomingPhotoUrl = mediaUrl;
      }

      tx.prepare('INSERT INTO wallets (user_id, balance, total_earned, total_spent) VALUES (?, 250, 250, 0)').run(
        newId
      );
      tx.prepare(
        `INSERT INTO wallet_transactions (id, user_id, type, amount, title, subtitle)
         VALUES (?, ?, 'DAILY_CHECKIN', 250, 'Welcome to NPost', 'Account created')`
      ).run(`wtx_${crypto.randomUUID().slice(0, 10)}`, newId);
      tx.prepare('INSERT INTO user_settings (user_id) VALUES (?)').run(newId);
    });
    userRow = {
      id: newId,
      status: 'ACTIVE',
      avatar_url: incomingPhotoUrl,
      telegram_photo_url: incomingPhotoUrl,
    };
  } else {
    if (!incomingPhotoUrl && !userRow.telegram_photo_url) {
      const botDataUrl = await fetchTelegramBotAvatarDataUrl(tgId, botToken);
      if (botDataUrl) {
        const parsedImg = parseAndValidateImageDataUrl(botDataUrl, 2 * 1024 * 1024);
        if (parsedImg.ok) {
          const mediaId = `med_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
          db.prepare(
            'INSERT INTO media_assets (id, user_id, kind, mime_type, data, byte_size) VALUES (?, ?, ?, ?, ?, ?)'
          ).run(
            mediaId,
            userRow.id,
            'telegram_avatar',
            parsedImg.mimeType,
            parsedImg.buffer,
            parsedImg.buffer.length
          );
          incomingPhotoUrl = `/api/v1/media/${mediaId}`;
        }
      }
    }

    const { nextTelegramPhotoUrl, nextAvatarUrl } = resolveTelegramLoginAvatarUpdate({
      existingAvatarUrl: userRow.avatar_url,
      existingTelegramPhotoUrl: userRow.telegram_photo_url,
      incomingTelegramPhotoUrl: incomingPhotoUrl,
    });
    db.prepare('UPDATE users SET telegram_photo_url = ?, avatar_url = ? WHERE id = ?').run(
      nextTelegramPhotoUrl,
      nextAvatarUrl,
      userRow.id
    );
  }

  if (userRow.status === 'BANNED') {
    res.status(403).json({ error: 'This account is banned.' });
    return;
  }

  const session = createSessionForUser(userRow.id, 'TELEGRAM_MINI_APP');
  const profile = getFullUserProfile(userRow.id, userRow.id);
  const perms = (
    db
      .prepare('SELECT permission FROM role_permissions WHERE role = (SELECT role FROM users WHERE id = ?)')
      .all(userRow.id) as { permission: string }[]
  ).map((p) => p.permission);
  res.json({
    token: session.token,
    expiresAt: session.expiresAt,
    user: profile,
    permissions: perms,
    authMode: 'TELEGRAM_MINI_APP',
  });
});

const previewAuthSchema = z.object({
  username: z.string().min(2).max(40).default('nadiaanindya'),
});

/**
 * Browser preview session bootstrap (only active when ALLOW_PREVIEW_AUTH !== 'false').
 * Issues a real server-signed HMAC session token held in JS memory; never bypasses backend RBAC.
 */
router.post('/preview', rateLimit(40, 60_000), (req, res) => {
  if (process.env.ALLOW_PREVIEW_AUTH === 'false') {
    res.status(403).json({ error: 'Preview authentication is disabled in production.' });
    return;
  }

  const parsed = previewAuthSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid preview account request.' });
    return;
  }

  const db = getDb();
  const user = db
    .prepare('SELECT id, role, status FROM users WHERE username = ?')
    .get(parsed.data.username) as { id: string; role: string; status: string } | undefined;

  if (!user) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }
  if (user.status === 'BANNED') {
    res.status(403).json({ error: 'This account is banned.' });
    return;
  }

  const session = createSessionForUser(user.id, 'PREVIEW_SESSION');
  const profile = getFullUserProfile(user.id, user.id);
  const perms = (
    db.prepare('SELECT permission FROM role_permissions WHERE role = ?').all(user.role) as {
      permission: string;
    }[]
  ).map((p) => p.permission);

  res.json({
    token: session.token,
    expiresAt: session.expiresAt,
    user: profile,
    permissions: perms,
    authMode: 'PREVIEW_SESSION',
  });
});

router.get('/preview-accounts', (_req, res) => {
  if (process.env.ALLOW_PREVIEW_AUTH === 'false') {
    res.json({ accounts: [] });
    return;
  }
  const db = getDb();
  const accounts = db
    .prepare(
      `SELECT id, username, display_name as displayName, avatar_initials as avatarInitials,
              avatar_color as avatarColor, COALESCE(avatar_url, telegram_photo_url) as avatarUrl,
              role, telegram_verified as telegramVerified
       FROM users
       ORDER BY CASE role
         WHEN 'DEVELOPER' THEN 1
         WHEN 'ADMIN' THEN 2
         WHEN 'MODERATOR' THEN 3
         WHEN 'SUPPORT' THEN 4
         ELSE 5
       END, username ASC`
    )
    .all();
  res.json({ accounts });
});

router.get('/me', requireAuth, (req, res) => {
  const profile = getFullUserProfile(req.auth!.userId, req.auth!.userId);
  if (!profile) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  res.json({
    user: profile,
    permissions: req.auth!.permissions,
  });
});

router.post('/refresh', requireAuth, (req, res) => {
  const db = getDb();
  db.prepare('UPDATE sessions SET revoked = 1 WHERE id = ?').run(req.auth!.sessionId);
  const next = createSessionForUser(req.auth!.userId, 'SESSION_REFRESH');
  res.json({ token: next.token, expiresAt: next.expiresAt });
});

router.post('/logout', requireAuth, (req, res) => {
  const db = getDb();
  db.prepare('UPDATE sessions SET revoked = 1 WHERE id = ?').run(req.auth!.sessionId);
  res.json({ ok: true });
});

router.get('/sessions', requireAuth, (req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, auth_method as authMethod, revoked, expires_at as expiresAt, created_at as createdAt
       FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 10`
    )
    .all(req.auth!.userId);
  res.json({ sessions: rows, currentSessionId: req.auth!.sessionId });
});

export default router;
