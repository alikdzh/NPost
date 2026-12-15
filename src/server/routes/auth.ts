import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getCollections, toStorageBinary } from '../db/database';
import { getFullUserProfile } from '../db/queries';
import { verifyTelegramInitData } from '../core/telegramAuth';
import {
  isAllowedProfileMediaUrl,
  parseAndValidateImageDataUrl,
  resolveTelegramLoginAvatarUpdate,
} from '../core/mediaValidation';
import { getPlatformConfig } from '../core/platformConfig';
import { asyncHandler, createSessionForUser, rateLimit, requireAuth } from '../middleware/auth';
import { DEFAULT_ROLE_PERMISSIONS, resolveEnvAssignedRole } from '../core/rbac';
import { ROLE_HIERARCHY, type RoleName } from '../../shared/types';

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

router.post(
  '/telegram',
  rateLimit(30, 60_000),
  asyncHandler(async (req, res) => {
    const parsed = telegramAuthSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid Telegram auth payload.' });
      return;
    }

    const botToken = (process.env.TELEGRAM_BOT_TOKEN || '')
      .trim()
      .replace(/^["']|["']$/g, '')
      .trim();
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
    const db = await getCollections();

    let incomingPhotoUrl =
      tgUser.photo_url && isAllowedProfileMediaUrl(tgUser.photo_url) ? tgUser.photo_url : null;

    let userRow = await db.users.findOne({ telegramId: tgId });
    const config = await getPlatformConfig();

    if (!userRow) {
      const envRole = resolveEnvAssignedRole(tgId);
      if (!config.allow_public_registration && !envRole) {
        res.status(403).json({
          error: 'New registrations are currently closed by administrator.',
        });
        return;
      }

      const newId = `u_${crypto.randomUUID().slice(0, 10)}`;
      let baseUsername = (tgUser.username || `tg_${tgId}`).toLowerCase().replace(/[^a-z0-9_]/g, '');
      const existingUsername = await db.users.findOne({ username: baseUsername });
      if (existingUsername) {
        baseUsername = `${baseUsername}_${tgId.slice(-4)}`;
      }
      const displayName = [tgUser.first_name, tgUser.last_name].filter(Boolean).join(' ') || baseUsername;
      const initials = displayName.slice(0, 1).toUpperCase() || 'N';
      const nowIso = new Date().toISOString();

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

      if (botImage) {
        const mediaId = `med_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
        await db.media_assets.insertOne({
          _id: mediaId,
          userId: newId,
          kind: 'telegram_avatar',
          mimeType: botImage.mimeType,
          data: toStorageBinary(botImage.buffer),
          byteSize: botImage.buffer.length,
          createdAt: nowIso,
        });
        incomingPhotoUrl = `/api/v1/media/${mediaId}`;
      }

      const assignedRole: RoleName = envRole ?? 'USER';
      const categoryLabel =
        assignedRole === 'DEVELOPER'
          ? 'Platform Lead'
          : assignedRole === 'ADMIN'
            ? 'Administrator'
            : 'Member';

      const newUserDoc = {
        _id: newId,
        telegramId: tgId,
        username: baseUsername,
        displayName,
        avatarInitials: initials,
        avatarColor: 'from-[#8B35F5] to-[#B14AFF]',
        avatarUrl: incomingPhotoUrl,
        telegramPhotoUrl: incomingPhotoUrl,
        coverUrl: null,
        coverMimeType: null,
        coverGradient: 'from-[#2A154B] via-[#1B1230] to-[#09080F]',
        bio: '',
        categoryLabel,
        telegramVerified: Boolean(tgUser.is_premium),
        telegramConnected: true,
        role: assignedRole,
        status: 'ACTIVE' as const,
        timezone: parsed.data.timezone || 'UTC',
        followersSeed: 0,
        followingSeed: 0,
        currentStreakDays: 0,
        totalStreakDays: 0,
        longestStreakDays: 0,
        streakFreezeCount: 0,
        createdAt: nowIso,
      };
      await db.users.insertOne(newUserDoc);

      const starterCoins = config.starter_coins;
      await Promise.all([
        db.wallets.insertOne({
          _id: newId,
          userId: newId,
          balance: starterCoins,
          totalEarned: starterCoins,
          totalSpent: 0,
          updatedAt: nowIso,
        }),
        db.wallet_transactions.insertOne({
          _id: `wtx_${crypto.randomUUID().slice(0, 10)}`,
          userId: newId,
          type: 'DAILY_CHECKIN',
          amount: starterCoins,
          title: 'Welcome to NPost',
          subtitle: 'Account created',
          createdAt: nowIso,
        }),
        db.user_settings.insertOne({
          _id: newId,
          userId: newId,
          privacyProfileVisibility: 'PUBLIC',
          showStreakOnProfile: true,
          allowStreakInvites: true,
          notificationsSocial: true,
          notificationsStreaks: true,
          notificationsGifts: true,
          notificationsTelegramBot: true,
          streakReminderEnabled: true,
          streakReminderTime: config.default_streak_reminder_time,
          theme: 'OBSIDIAN_VIOLET',
          language: 'en',
        }),
      ]);

      userRow = newUserDoc;
    } else {
      if (!incomingPhotoUrl && !userRow.telegramPhotoUrl) {
        const botDataUrl = await fetchTelegramBotAvatarDataUrl(tgId, botToken);
        if (botDataUrl) {
          const parsedImg = parseAndValidateImageDataUrl(botDataUrl, 2 * 1024 * 1024);
          if (parsedImg.ok) {
            const mediaId = `med_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
            await db.media_assets.insertOne({
              _id: mediaId,
              userId: userRow._id,
              kind: 'telegram_avatar',
              mimeType: parsedImg.mimeType,
              data: toStorageBinary(parsedImg.buffer),
              byteSize: parsedImg.buffer.length,
              createdAt: new Date().toISOString(),
            });
            incomingPhotoUrl = `/api/v1/media/${mediaId}`;
          }
        }
      }

      const { nextTelegramPhotoUrl, nextAvatarUrl } = resolveTelegramLoginAvatarUpdate({
        existingAvatarUrl: userRow.avatarUrl,
        existingTelegramPhotoUrl: userRow.telegramPhotoUrl,
        incomingTelegramPhotoUrl: incomingPhotoUrl,
      });

      const envRole = resolveEnvAssignedRole(tgId);
      const nextRole: RoleName =
        envRole && ROLE_HIERARCHY[envRole] > ROLE_HIERARCHY[userRow.role]
          ? envRole
          : userRow.role;

      await db.users.updateOne(
        { _id: userRow._id },
        {
          $set: {
            telegramPhotoUrl: nextTelegramPhotoUrl,
            avatarUrl: nextAvatarUrl,
            role: nextRole,
          },
        }
      );
      userRow = { ...userRow, role: nextRole };
    }

    if (userRow.status === 'BANNED') {
      res.status(403).json({ error: 'This account is banned.' });
      return;
    }

    const session = await createSessionForUser(userRow._id, 'TELEGRAM_MINI_APP');
    const [profile, rolePermDoc] = await Promise.all([
      getFullUserProfile(userRow._id, userRow._id),
      db.role_permissions.findOne({ _id: userRow.role }),
    ]);

    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: profile,
      permissions: Array.from(
        new Set([
          ...(DEFAULT_ROLE_PERMISSIONS[userRow.role] ?? []),
          ...(rolePermDoc?.permissions ?? []),
        ])
      ),
      authMode: 'TELEGRAM_MINI_APP',
    });
  })
);

const previewAuthSchema = z.object({
  username: z.string().min(2).max(40),
});

/**
 * Browser preview session bootstrap (only active when ALLOW_PREVIEW_AUTH !== 'false').
 * Issues a real server-signed HMAC session token held in JS memory; never bypasses backend RBAC.
 */
router.post(
  '/preview',
  rateLimit(40, 60_000),
  asyncHandler(async (req, res) => {
    if (process.env.ALLOW_PREVIEW_AUTH === 'false') {
      res.status(403).json({ error: 'Preview authentication is disabled in production.' });
      return;
    }

    const parsed = previewAuthSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid preview account request.' });
      return;
    }

    const db = await getCollections();
    let user = await db.users.findOne({ username: parsed.data.username });
    if (!user) {
      res.status(404).json({ error: 'Account not found.' });
      return;
    }
    if (user.status === 'BANNED') {
      res.status(403).json({ error: 'This account is banned.' });
      return;
    }

    const envRole = resolveEnvAssignedRole(user.telegramId);
    if (envRole && ROLE_HIERARCHY[envRole] > ROLE_HIERARCHY[user.role]) {
      await db.users.updateOne({ _id: user._id }, { $set: { role: envRole } });
      user = { ...user, role: envRole };
    }

    const session = await createSessionForUser(user._id, 'PREVIEW_SESSION');
    const [profile, rolePermDoc] = await Promise.all([
      getFullUserProfile(user._id, user._id),
      db.role_permissions.findOne({ _id: user.role }),
    ]);

    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: profile,
      permissions: Array.from(
        new Set([
          ...(DEFAULT_ROLE_PERMISSIONS[user.role] ?? []),
          ...(rolePermDoc?.permissions ?? []),
        ])
      ),
      authMode: 'PREVIEW_SESSION',
    });
  })
);

const ROLE_ORDER: Record<RoleName, number> = {
  DEVELOPER: 1,
  ADMIN: 2,
  MODERATOR: 3,
  SUPPORT: 4,
  USER: 5,
};

router.get(
  '/preview-accounts',
  asyncHandler(async (_req, res) => {
    const db = await getCollections();
    const botSetting = await db.platform_settings.findOne({ _id: 'bot_username' });
    const botUsername =
      (process.env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, '') ||
      botSetting?.value ||
      '';

    if (process.env.ALLOW_PREVIEW_AUTH === 'false') {
      res.json({ accounts: [], previewEnabled: false, botUsername });
      return;
    }

    const users = await db.users.find().toArray();
    const accounts = users
      .sort((a, b) => {
        const rDiff = (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9);
        if (rDiff !== 0) return rDiff;
        return a.username.localeCompare(b.username);
      })
      .map((u) => ({
        id: u._id,
        username: u.username,
        displayName: u.displayName,
        avatarInitials: u.avatarInitials,
        avatarColor: u.avatarColor,
        avatarUrl: u.avatarUrl ?? u.telegramPhotoUrl ?? null,
        role: u.role,
        telegramVerified: u.telegramVerified ? 1 : 0,
      }));
    res.json({ accounts, previewEnabled: true, botUsername });
  })
);

router.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const profile = await getFullUserProfile(req.auth!.userId, req.auth!.userId);
    if (!profile) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    res.json({
      user: profile,
      permissions: req.auth!.permissions,
    });
  })
);

router.post(
  '/refresh',
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getCollections();
    await db.sessions.updateOne({ _id: req.auth!.sessionId }, { $set: { revoked: true } });
    const next = await createSessionForUser(req.auth!.userId, 'SESSION_REFRESH');
    res.json({ token: next.token, expiresAt: next.expiresAt });
  })
);

router.post(
  '/logout',
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getCollections();
    await db.sessions.updateOne({ _id: req.auth!.sessionId }, { $set: { revoked: true } });
    res.json({ ok: true });
  })
);

router.get(
  '/sessions',
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getCollections();
    const rows = await db.sessions
      .find({ userId: req.auth!.userId })
      .sort({ createdAt: -1 })
      .limit(10)
      .toArray();
    res.json({
      sessions: rows.map((s) => ({
        id: s._id,
        authMethod: s.authMethod,
        revoked: s.revoked ? 1 : 0,
        expiresAt: s.expiresAt,
        createdAt: s.createdAt,
      })),
      currentSessionId: req.auth!.sessionId,
    });
  })
);

router.post(
  '/presence',
  requireAuth,
  asyncHandler(async (req, res) => {
    const active = req.body?.active !== false;
    const db = await getCollections();
    const activeUntil = active ? new Date(Date.now() + 75_000).toISOString() : null;
    await db.users.updateOne(
      { _id: req.auth!.userId },
      { $set: { miniAppActiveUntil: activeUntil } }
    );
    res.json({ ok: true, active, activeUntil });
  })
);

export default router;
