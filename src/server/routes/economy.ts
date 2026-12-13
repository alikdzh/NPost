import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getDb, withTransaction } from '../db/database';
import { getPublicUserSummary } from '../db/queries';
import { calculatePremiumExpiry, evaluateGiftTransfer, PREMIUM_PLANS } from '../core/economyRules';
import { rateLimit, requireActiveAccount, requireAuth } from '../middleware/auth';
import { realtimeHub } from '../ws';
import type { NotificationDTO } from '../../shared/types';

const router = Router();

router.get('/wallet', requireAuth, (req, res) => {
  const db = getDb();
  const userId = req.auth!.userId;
  const wallet = db.prepare('SELECT balance, total_earned, total_spent FROM wallets WHERE user_id = ?').get(
    userId
  ) as { balance: number; total_earned: number; total_spent: number } | undefined;

  const txs = db
    .prepare(
      `SELECT id, type, amount, title, subtitle, created_at as createdAt
       FROM wallet_transactions WHERE user_id = ?
       ORDER BY created_at DESC LIMIT 50`
    )
    .all(userId);

  res.json({
    balance: wallet?.balance ?? 0,
    totalEarned: wallet?.total_earned ?? 0,
    totalSpent: wallet?.total_spent ?? 0,
    transactions: txs,
  });
});

router.get('/gifts', requireAuth, (_req, res) => {
  const db = getDb();
  const gifts = db
    .prepare(
      'SELECT id, slug, name, icon, description, coin_price as coinPrice, category, enabled FROM gifts WHERE enabled = 1 ORDER BY coin_price ASC'
    )
    .all() as {
    id: string;
    slug: string;
    name: string;
    icon: string;
    description: string;
    coinPrice: number;
    category: string;
    enabled: number;
  }[];

  res.json({
    gifts: gifts.map((g) => ({ ...g, enabled: g.enabled === 1 })),
  });
});

const sendGiftSchema = z.object({
  giftId: z.string().min(1),
  recipientId: z.string().min(1),
  message: z.string().trim().max(180).optional().default(''),
  idempotencyKey: z.string().min(8).max(80).optional(),
});

router.post('/gifts/send', requireAuth, requireActiveAccount, rateLimit(15, 60_000), (req, res) => {
  const parsed = sendGiftSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid gift request.' });
    return;
  }

  const senderId = req.auth!.userId;
  const { giftId, recipientId, message, idempotencyKey } = parsed.data;

  try {
    const result = withTransaction((tx) => {
      if (idempotencyKey) {
        const dup = tx
          .prepare('SELECT id FROM wallet_transactions WHERE idempotency_key = ?')
          .get(idempotencyKey);
        if (dup) {
          throw new Error('DUPLICATE');
        }
      }

      const gift = tx
        .prepare('SELECT id, name, coin_price, enabled FROM gifts WHERE id = ?')
        .get(giftId) as
        | { id: string; name: string; coin_price: number; enabled: number }
        | undefined;
      if (!gift) throw new Error('GIFT_NOT_FOUND');

      const recipient = tx.prepare('SELECT id, display_name FROM users WHERE id = ?').get(recipientId) as
        | { id: string; display_name: string }
        | undefined;
      if (!recipient) throw new Error('RECIPIENT_NOT_FOUND');

      const senderWallet = tx
        .prepare('SELECT balance FROM wallets WHERE user_id = ?')
        .get(senderId) as { balance: number } | undefined;
      const recipientWallet = tx
        .prepare('SELECT balance FROM wallets WHERE user_id = ?')
        .get(recipientId) as { balance: number } | undefined;

      const evalRes = evaluateGiftTransfer({
        senderId,
        recipientId,
        senderBalance: senderWallet?.balance ?? 0,
        recipientBalance: recipientWallet?.balance ?? 0,
        giftPrice: gift.coin_price,
        giftEnabled: gift.enabled === 1,
      });

      if (!evalRes.ok) {
        return {
          ok: false as const,
          shortfall: evalRes.shortfall,
          currentBalance: senderWallet?.balance ?? 0,
          giftPrice: gift.coin_price,
          reason: evalRes.reason,
        };
      }

      tx.prepare(
        "UPDATE wallets SET balance = ?, total_spent = total_spent + ?, updated_at = datetime('now') WHERE user_id = ?"
      ).run(evalRes.newSenderBalance, gift.coin_price, senderId);

      const recipientBonus = evalRes.newRecipientBalance - (recipientWallet?.balance ?? 0);
      tx.prepare(
        "UPDATE wallets SET balance = ?, total_earned = total_earned + ?, updated_at = datetime('now') WHERE user_id = ?"
      ).run(evalRes.newRecipientBalance, recipientBonus, recipientId);

      const giftTxId = `gtx_${crypto.randomUUID().slice(0, 10)}`;
      tx.prepare(
        'INSERT INTO gift_transactions (id, gift_id, sender_id, recipient_id, coin_price, message) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(giftTxId, gift.id, senderId, recipientId, gift.coin_price, message);

      tx.prepare(
        `INSERT INTO wallet_transactions (id, user_id, type, amount, title, subtitle, idempotency_key)
         VALUES (?, ?, 'GIFT_SENT', ?, ?, 'Today', ?)`
      ).run(
        `wtx_${crypto.randomUUID().slice(0, 10)}`,
        senderId,
        -gift.coin_price,
        `${gift.name} gift sent to ${recipient.display_name.split(' ')[0]}`,
        idempotencyKey ?? null
      );

      tx.prepare(
        `INSERT INTO wallet_transactions (id, user_id, type, amount, title, subtitle)
         VALUES (?, ?, 'GIFT_RECEIVED', ?, ?, 'Today')`
      ).run(
        `wtx_${crypto.randomUUID().slice(0, 10)}`,
        recipientId,
        recipientBonus,
        `Gift from ${req.auth!.displayName.split(' ')[0]}`
      );

      tx.prepare(
        `INSERT INTO notifications (id, user_id, category, type, actor_id, title, body, target_route)
         VALUES (?, ?, 'GIFTS', 'GIFT_RECEIVED', ?, ?, ?, '/wallet')`
      ).run(
        `n_${crypto.randomUUID().slice(0, 10)}`,
        recipientId,
        senderId,
        `You received a ${gift.name} gift`,
        message || `${req.auth!.displayName.split(' ')[0]} sent you a ${gift.name} gift.`
      );

      return {
        ok: true as const,
        giftName: gift.name,
        recipientName: recipient.display_name,
        newBalance: evalRes.newSenderBalance,
      };
    });

    if (!result.ok) {
      res.status(400).json(result);
      return;
    }

    realtimeHub.broadcast({ type: 'GIFT_SENT', payload: result });
    res.json(result);
  } catch (err) {
    if (err instanceof Error && err.message === 'DUPLICATE') {
      res.status(409).json({ error: 'Duplicate gift transaction ignored.' });
      return;
    }
    if (err instanceof Error && err.message === 'GIFT_NOT_FOUND') {
      res.status(404).json({ error: 'Gift not found.' });
      return;
    }
    if (err instanceof Error && err.message === 'RECIPIENT_NOT_FOUND') {
      res.status(404).json({ error: 'Recipient not found.' });
      return;
    }
    res.status(500).json({ error: 'Failed to process gift transaction.' });
  }
});

const starsInvoiceSchema = z.object({
  packageCode: z.enum(['COINS_500', 'COINS_1200', 'COINS_3000']),
});

const COIN_PACKAGES = {
  COINS_500: { coins: 500, stars: 50, title: '500 NPost Coins' },
  COINS_1200: { coins: 1200, stars: 100, title: '1,200 NPost Coins' },
  COINS_3000: { coins: 3000, stars: 220, title: '3,000 NPost Coins' },
};

router.post('/coins/create-stars-invoice', requireAuth, async (req, res) => {
  const parsed = starsInvoiceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid coin package.' });
    return;
  }

  const pkg = COIN_PACKAGES[parsed.data.packageCode];
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  if (!botToken) {
    res.status(503).json({
      configured: false,
      error:
        'Telegram Stars billing requires TELEGRAM_BOT_TOKEN on the server. Configure it in Secrets to create live Telegram Stars invoices.',
      package: pkg,
    });
    return;
  }

  try {
    const resp = await fetch(`https://api.telegram.org/bot${botToken}/createInvoiceLink`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: pkg.title,
        description: `Top up ${pkg.coins} NPost Coins in your wallet.`,
        payload: JSON.stringify({
          userId: req.auth!.userId,
          packageCode: parsed.data.packageCode,
        }),
        currency: 'XTR',
        prices: [{ label: pkg.title, amount: pkg.stars }],
      }),
    });
    const data = (await resp.json()) as { ok: boolean; result?: string; description?: string };
    if (!data.ok || !data.result) {
      res.status(502).json({ error: data.description || 'Telegram Bot API rejected invoice.' });
      return;
    }
    res.json({ configured: true, invoiceLink: data.result, package: pkg });
  } catch {
    res.status(502).json({ error: 'Failed to contact Telegram Bot API.' });
  }
});

router.get('/premium', requireAuth, (req, res) => {
  const db = getDb();
  const sub = db
    .prepare(
      `SELECT plan, status, auto_renew as autoRenew, accent_theme as accentTheme, expires_at as expiresAt
       FROM premium_subscriptions WHERE user_id = ? ORDER BY expires_at DESC LIMIT 1`
    )
    .get(req.auth!.userId) as
    | {
        plan: 'WEEKLY' | 'MONTHLY';
        status: string;
        autoRenew: number;
        accentTheme: string;
        expiresAt: string;
      }
    | undefined;

  const isActive = Boolean(
    sub && sub.status === 'ACTIVE' && new Date(sub.expiresAt).getTime() > Date.now()
  );

  res.json({
    status: {
      isActive,
      plan: isActive ? sub!.plan : null,
      expiresAt: isActive ? sub!.expiresAt : null,
      autoRenew: isActive ? sub!.autoRenew === 1 : false,
      accentTheme: sub?.accentTheme ?? 'VIOLET_PRISM',
    },
    plans: Object.values(PREMIUM_PLANS),
    telegramStarsConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
  });
});

const subscribeSchema = z.object({
  plan: z.enum(['WEEKLY', 'MONTHLY']),
  paymentMethod: z.enum(['COINS', 'TELEGRAM_STARS']).default('COINS'),
});

router.post('/premium/subscribe', requireAuth, requireActiveAccount, (req, res) => {
  const parsed = subscribeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid subscription plan.' });
    return;
  }

  if (parsed.data.paymentMethod === 'TELEGRAM_STARS' && !process.env.TELEGRAM_BOT_TOKEN) {
    res.status(503).json({
      configured: false,
      error:
        'Telegram Stars checkout requires TELEGRAM_BOT_TOKEN configured on the server. You can activate NPost Premium using NPost Coins instead.',
    });
    return;
  }

  const coinCost = parsed.data.plan === 'WEEKLY' ? 400 : 1200;
  const userId = req.auth!.userId;

  try {
    const result = withTransaction((tx) => {
      const wallet = tx.prepare('SELECT balance FROM wallets WHERE user_id = ?').get(userId) as
        | { balance: number }
        | undefined;
      if ((wallet?.balance ?? 0) < coinCost) {
        return {
          ok: false as const,
          shortfall: coinCost - (wallet?.balance ?? 0),
          coinCost,
        };
      }

      const existing = tx
        .prepare(
          "SELECT expires_at FROM premium_subscriptions WHERE user_id = ? AND status = 'ACTIVE' ORDER BY expires_at DESC LIMIT 1"
        )
        .get(userId) as { expires_at: string } | undefined;

      const newExpiry = calculatePremiumExpiry(existing?.expires_at ?? null, parsed.data.plan);

      tx.prepare(
        "UPDATE wallets SET balance = balance - ?, total_spent = total_spent + ?, updated_at = datetime('now') WHERE user_id = ?"
      ).run(coinCost, coinCost, userId);

      tx.prepare(
        `INSERT INTO wallet_transactions (id, user_id, type, amount, title, subtitle)
         VALUES (?, ?, 'PREMIUM_SUBSCRIPTION', ?, ?, 'Today')`
      ).run(
        `wtx_${crypto.randomUUID().slice(0, 10)}`,
        userId,
        -coinCost,
        `NPost Premium (${parsed.data.plan})`
      );

      tx.prepare(
        `INSERT INTO premium_subscriptions (id, user_id, plan, status, auto_renew, expires_at)
         VALUES (?, ?, ?, 'ACTIVE', 1, ?)`
      ).run(`prem_${crypto.randomUUID().slice(0, 10)}`, userId, parsed.data.plan, newExpiry);

      return { ok: true as const, plan: parsed.data.plan, expiresAt: newExpiry };
    });

    if (!result.ok) {
      res.status(400).json({
        error: `Insufficient NPost Coins (${result.shortfall} short for ${result.coinCost} coin plan).`,
        shortfall: result.shortfall,
      });
      return;
    }

    res.json(result);
  } catch {
    res.status(500).json({ error: 'Failed to activate subscription.' });
  }
});

router.post('/premium/cancel', requireAuth, (req, res) => {
  const db = getDb();
  db.prepare(
    "UPDATE premium_subscriptions SET auto_renew = 0 WHERE user_id = ? AND status = 'ACTIVE'"
  ).run(req.auth!.userId);
  res.json({ ok: true });
});

router.get('/notifications', requireAuth, (req, res) => {
  const category = String(req.query.category || 'ALL').toUpperCase();
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT n.*, si.status as inv_status
       FROM notifications n
       LEFT JOIN streak_invitations si ON si.id = n.invitation_id
       WHERE n.user_id = ?
         ${category !== 'ALL' ? 'AND n.category = ?' : ''}
       ORDER BY n.created_at DESC LIMIT 40`
    )
    .all(...(category !== 'ALL' ? [req.auth!.userId, category] : [req.auth!.userId])) as {
    id: string;
    category: 'SOCIAL' | 'STREAK' | 'GIFTS' | 'SYSTEM';
    type: string;
    actor_id: string | null;
    title: string;
    body: string;
    invitation_id: string | null;
    invitation_type: 'COUPLE' | 'FRIEND' | 'GROUP' | null;
    inv_status: 'PENDING' | 'ACCEPTED' | 'DECLINED' | null;
    target_route: string | null;
    is_read: number;
    created_at: string;
  }[];

  const notifications: NotificationDTO[] = rows.map((r) => ({
    id: r.id,
    category: r.category,
    type: r.type,
    actor: r.actor_id ? getPublicUserSummary(r.actor_id) : null,
    title: r.title,
    body: r.body,
    actionRequired:
      r.invitation_id && r.invitation_type
        ? {
            invitationId: r.invitation_id,
            invitationType: r.invitation_type,
            status: r.inv_status ?? 'PENDING',
          }
        : null,
    targetRoute: r.target_route,
    isRead: r.is_read === 1,
    createdAt: r.created_at,
  }));

  const unreadCount = notifications.filter((n) => !n.isRead).length;
  res.json({ notifications, unreadCount });
});

router.post('/notifications/read-all', requireAuth, (req, res) => {
  const db = getDb();
  db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.auth!.userId);
  res.json({ ok: true });
});

router.post('/notifications/:id/read', requireAuth, (req, res) => {
  const db = getDb();
  db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?').run(
    String(req.params.id),
    req.auth!.userId
  );
  res.json({ ok: true });
});

router.get('/settings', requireAuth, (req, res) => {
  const db = getDb();
  const row = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(req.auth!.userId) as
    | Record<string, unknown>
    | undefined;
  res.json({
    settings: {
      privacyProfileVisibility:
        (row?.privacy_profile_visibility as string) || 'PUBLIC',
      showStreakOnProfile: Number(row?.show_streak_on_profile ?? 1) === 1,
      allowStreakInvites: Number(row?.allow_streak_invites ?? 1) === 1,
      notificationsSocial: Number(row?.notifications_social ?? 1) === 1,
      notificationsStreaks: Number(row?.notifications_streaks ?? 1) === 1,
      notificationsGifts: Number(row?.notifications_gifts ?? 1) === 1,
      notificationsTelegramBot: Number(row?.notifications_telegram_bot ?? 1) === 1,
      theme: (row?.theme as string) || 'OBSIDIAN_VIOLET',
      language: (row?.language as string) || 'en',
    },
  });
});

const settingsSchema = z.object({
  privacyProfileVisibility: z.enum(['PUBLIC', 'FOLLOWERS_ONLY']).optional(),
  showStreakOnProfile: z.boolean().optional(),
  allowStreakInvites: z.boolean().optional(),
  notificationsSocial: z.boolean().optional(),
  notificationsStreaks: z.boolean().optional(),
  notificationsGifts: z.boolean().optional(),
  notificationsTelegramBot: z.boolean().optional(),
  theme: z.enum(['OBSIDIAN_VIOLET', 'MIDNIGHT_DARK']).optional(),
  language: z.enum(['en', 'id']).optional(),
});

router.patch('/settings', requireAuth, (req, res) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid settings update.' });
    return;
  }
  const s = parsed.data;
  const db = getDb();
  db.prepare(
    `UPDATE user_settings SET
      privacy_profile_visibility = COALESCE(?, privacy_profile_visibility),
      show_streak_on_profile = COALESCE(?, show_streak_on_profile),
      allow_streak_invites = COALESCE(?, allow_streak_invites),
      notifications_social = COALESCE(?, notifications_social),
      notifications_streaks = COALESCE(?, notifications_streaks),
      notifications_gifts = COALESCE(?, notifications_gifts),
      notifications_telegram_bot = COALESCE(?, notifications_telegram_bot),
      theme = COALESCE(?, theme),
      language = COALESCE(?, language)
     WHERE user_id = ?`
  ).run(
    s.privacyProfileVisibility ?? null,
    s.showStreakOnProfile === undefined ? null : s.showStreakOnProfile ? 1 : 0,
    s.allowStreakInvites === undefined ? null : s.allowStreakInvites ? 1 : 0,
    s.notificationsSocial === undefined ? null : s.notificationsSocial ? 1 : 0,
    s.notificationsStreaks === undefined ? null : s.notificationsStreaks ? 1 : 0,
    s.notificationsGifts === undefined ? null : s.notificationsGifts ? 1 : 0,
    s.notificationsTelegramBot === undefined ? null : s.notificationsTelegramBot ? 1 : 0,
    s.theme ?? null,
    s.language ?? null,
    req.auth!.userId
  );
  res.json({ ok: true });
});

export default router;
