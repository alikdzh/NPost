import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getCollections, isDuplicateKeyError } from '../db/database';
import { getPublicUserSummariesBatch, invalidateUserSummaryCache } from '../db/queries';
import {
  calculatePremiumExpiry,
  evaluateGiftTransfer,
  evaluateStreakFreezePurchase,
  PREMIUM_PLANS,
} from '../core/economyRules';
import { getPlatformConfig } from '../core/platformConfig';
import { asyncHandler, rateLimit, requireActiveAccount, requireAuth } from '../middleware/auth';
import { realtimeHub } from '../ws';
import { dispatchNotification, buildTelegramNotificationPayload, sendTelegramBotMessageDetailed } from '../core/notifications';
import { getLocalClockParts, isValidIanaTimeZone, isValidReminderTime } from '../core/streakRules';
import type { NotificationDTO } from '../../shared/types';

const router = Router();

router.get(
  '/wallet',
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getCollections();
    const userId = req.auth!.userId;
    const [wallet, txs, userRow] = await Promise.all([
      db.wallets.findOne({ _id: userId }),
      db.wallet_transactions.find({ userId }).sort({ createdAt: -1 }).limit(50).toArray(),
      db.users.findOne({ _id: userId }),
    ]);

    res.json({
      balance: wallet?.balance ?? 0,
      totalEarned: wallet?.totalEarned ?? 0,
      totalSpent: wallet?.totalSpent ?? 0,
      streakFreezeCount: userRow?.streakFreezeCount ?? 0,
      transactions: txs.map((t) => ({
        id: t._id,
        type: t.type,
        amount: t.amount,
        title: t.title,
        subtitle: t.subtitle,
        createdAt: t.createdAt,
      })),
    });
  })
);

router.get(
  '/shop/items',
  requireAuth,
  asyncHandler(async (req, res) => {
    const userId = req.auth!.userId;
    const [db, config] = await Promise.all([getCollections(), getPlatformConfig()]);
    const [gifts, wallet, userRow] = await Promise.all([
      db.gifts.find({ enabled: true }).sort({ coinPrice: 1 }).toArray(),
      db.wallets.findOne({ _id: userId }),
      db.users.findOne({ _id: userId }),
    ]);

    res.json({
      balance: wallet?.balance ?? 0,
      streakFreeze: {
        enabled: config.streak_freeze_enabled,
        priceCoins: config.streak_freeze_price_coins,
        maxInventory: config.streak_freeze_max_inventory,
        ownedCount: userRow?.streakFreezeCount ?? 0,
        autoProtect: config.streak_freeze_auto_protect,
      },
      gifts: gifts.map((g) => ({
        id: g._id,
        slug: g.slug,
        name: g.name,
        icon: g.icon,
        description: g.description,
        coinPrice: g.coinPrice,
        category: g.category,
        enabled: g.enabled,
      })),
    });
  })
);

const buyStreakFreezeSchema = z.object({
  quantity: z.number().int().min(1).max(10).optional().default(1),
  idempotencyKey: z.string().min(8).max(80).optional(),
});

router.post(
  '/shop/streak-freeze/buy',
  requireAuth,
  requireActiveAccount,
  rateLimit(15, 60_000),
  asyncHandler(async (req, res) => {
    const parsed = buyStreakFreezeSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid purchase request.' });
      return;
    }

    const userId = req.auth!.userId;
    const { quantity, idempotencyKey } = parsed.data;
    const [db, config] = await Promise.all([getCollections(), getPlatformConfig()]);

    if (config.maintenance_mode && req.auth!.role === 'USER') {
      res.status(503).json({ error: 'Shop purchases are paused during maintenance mode.' });
      return;
    }

    if (idempotencyKey) {
      const dup = await db.wallet_transactions.findOne({ idempotencyKey });
      if (dup) {
        res.status(409).json({ error: 'Duplicate purchase ignored.' });
        return;
      }
    }

    const [wallet, userRow] = await Promise.all([
      db.wallets.findOne({ _id: userId }),
      db.users.findOne({ _id: userId }),
    ]);

    const currentBalance = wallet?.balance ?? 0;
    const ownedCount = userRow?.streakFreezeCount ?? 0;
    const evalRes = evaluateStreakFreezePurchase({
      enabled: config.streak_freeze_enabled,
      balance: currentBalance,
      ownedCount,
      maxInventory: config.streak_freeze_max_inventory,
      priceCoins: config.streak_freeze_price_coins,
      quantity,
    });

    if (!evalRes.ok) {
      res.status(400).json({
        ok: false,
        shortfall: evalRes.shortfall,
        currentBalance,
        priceCoins: evalRes.totalCost,
        ownedCount,
        maxInventory: config.streak_freeze_max_inventory,
        error: evalRes.reason,
        reason: evalRes.reason,
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const debitRes = await db.wallets.updateOne(
      { _id: userId, balance: { $gte: evalRes.totalCost } },
      {
        $inc: { balance: -evalRes.totalCost, totalSpent: evalRes.totalCost },
        $set: { updatedAt: nowIso },
      }
    );

    if (debitRes.modifiedCount === 0) {
      const latest = await db.wallets.findOne({ _id: userId });
      const bal = latest?.balance ?? 0;
      res.status(400).json({
        ok: false,
        shortfall: Math.max(0, evalRes.totalCost - bal),
        currentBalance: bal,
        priceCoins: evalRes.totalCost,
        error: 'Insufficient NPost Coins.',
        reason: 'Insufficient NPost Coins.',
      });
      return;
    }

    const capLimit = config.streak_freeze_max_inventory - quantity;
    const invRes = await db.users.updateOne(
      {
        _id: userId,
        $or: [
          { streakFreezeCount: { $exists: false } },
          { streakFreezeCount: { $lte: capLimit } },
        ],
      },
      { $inc: { streakFreezeCount: quantity } }
    );

    if (invRes.modifiedCount === 0) {
      await db.wallets.updateOne(
        { _id: userId },
        { $inc: { balance: evalRes.totalCost, totalSpent: -evalRes.totalCost } }
      );
      res.status(400).json({
        ok: false,
        shortfall: 0,
        ownedCount,
        maxInventory: config.streak_freeze_max_inventory,
        error: `Inventory limit reached (max ${config.streak_freeze_max_inventory} Streak Freezes).`,
        reason: `Inventory limit reached (max ${config.streak_freeze_max_inventory} Streak Freezes).`,
      });
      return;
    }

    try {
      await db.wallet_transactions.insertOne({
        _id: `wtx_${crypto.randomUUID().slice(0, 10)}`,
        userId,
        type: 'SHOP_PURCHASE',
        amount: -evalRes.totalCost,
        title: quantity > 1 ? `Purchased ${quantity}× Streak Freeze` : 'Purchased Streak Freeze',
        subtitle: 'Streak Protection',
        ...(idempotencyKey ? { idempotencyKey } : {}),
        createdAt: nowIso,
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        await Promise.all([
          db.wallets.updateOne(
            { _id: userId },
            { $inc: { balance: evalRes.totalCost, totalSpent: -evalRes.totalCost } }
          ),
          db.users.updateOne({ _id: userId }, { $inc: { streakFreezeCount: -quantity } }),
        ]);
        res.status(409).json({ error: 'Duplicate purchase ignored.' });
        return;
      }
      throw err;
    }

    const [updatedWallet, updatedUser] = await Promise.all([
      db.wallets.findOne({ _id: userId }),
      db.users.findOne({ _id: userId }),
    ]);

    res.json({
      ok: true,
      newBalance: updatedWallet?.balance ?? evalRes.newBalance,
      streakFreezeCount: updatedUser?.streakFreezeCount ?? evalRes.newOwnedCount,
      maxInventory: config.streak_freeze_max_inventory,
      priceCoins: config.streak_freeze_price_coins,
    });
  })
);

router.get(
  '/gifts',
  requireAuth,
  asyncHandler(async (_req, res) => {
    const db = await getCollections();
    const gifts = await db.gifts.find({ enabled: true }).sort({ coinPrice: 1 }).toArray();
    res.json({
      gifts: gifts.map((g) => ({
        id: g._id,
        slug: g.slug,
        name: g.name,
        icon: g.icon,
        description: g.description,
        coinPrice: g.coinPrice,
        category: g.category,
        enabled: g.enabled,
      })),
    });
  })
);

const sendGiftSchema = z.object({
  giftId: z.string().min(1),
  recipientId: z.string().min(1),
  message: z.string().trim().max(180).optional().default(''),
  idempotencyKey: z.string().min(8).max(80).optional(),
});

router.post(
  '/gifts/send',
  requireAuth,
  requireActiveAccount,
  rateLimit(15, 60_000),
  asyncHandler(async (req, res) => {
    const parsed = sendGiftSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid gift request.' });
      return;
    }

    const senderId = req.auth!.userId;
    const { giftId, recipientId, message, idempotencyKey } = parsed.data;
    const [db, config] = await Promise.all([getCollections(), getPlatformConfig()]);

    if (config.maintenance_mode && req.auth!.role === 'USER') {
      res.status(503).json({ error: 'Gift sending is paused during maintenance mode.' });
      return;
    }

    if (idempotencyKey) {
      const dup = await db.wallet_transactions.findOne({ idempotencyKey });
      if (dup) {
        res.status(409).json({ error: 'Duplicate gift transaction ignored.' });
        return;
      }
    }

    const [gift, recipient, senderWallet, recipientWallet] = await Promise.all([
      db.gifts.findOne({ _id: giftId }),
      db.users.findOne({ _id: recipientId }),
      db.wallets.findOne({ _id: senderId }),
      db.wallets.findOne({ _id: recipientId }),
    ]);

    if (!gift) {
      res.status(404).json({ error: 'Gift not found.' });
      return;
    }
    if (!recipient) {
      res.status(404).json({ error: 'Recipient not found.' });
      return;
    }

    const evalRes = evaluateGiftTransfer({
      senderId,
      recipientId,
      senderBalance: senderWallet?.balance ?? 0,
      recipientBalance: recipientWallet?.balance ?? 0,
      giftPrice: gift.coinPrice,
      giftEnabled: gift.enabled,
      recipientSharePercent: config.gift_recipient_share_percent,
    });

    if (!evalRes.ok) {
      res.status(400).json({
        ok: false,
        shortfall: evalRes.shortfall,
        currentBalance: senderWallet?.balance ?? 0,
        giftPrice: gift.coinPrice,
        reason: evalRes.reason,
      });
      return;
    }

    const nowIso = new Date().toISOString();

    // Atomic conditional debit prevents concurrent double-spend races
    const debitRes = await db.wallets.updateOne(
      { _id: senderId, balance: { $gte: gift.coinPrice } },
      {
        $inc: { balance: -gift.coinPrice, totalSpent: gift.coinPrice },
        $set: { updatedAt: nowIso },
      }
    );

    if (debitRes.modifiedCount === 0) {
      const latest = await db.wallets.findOne({ _id: senderId });
      const bal = latest?.balance ?? 0;
      res.status(400).json({
        ok: false,
        shortfall: Math.max(0, gift.coinPrice - bal),
        currentBalance: bal,
        giftPrice: gift.coinPrice,
        reason: 'Insufficient NPost Coins.',
      });
      return;
    }

    try {
      await db.wallet_transactions.insertOne({
        _id: `wtx_${crypto.randomUUID().slice(0, 10)}`,
        userId: senderId,
        type: 'GIFT_SENT',
        amount: -gift.coinPrice,
        title: `${gift.name} gift sent to ${recipient.displayName.split(' ')[0]}`,
        subtitle: 'Today',
        ...(idempotencyKey ? { idempotencyKey } : {}),
        createdAt: nowIso,
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        // Refund atomic debit on concurrent duplicate idempotency key
        await db.wallets.updateOne(
          { _id: senderId },
          { $inc: { balance: gift.coinPrice, totalSpent: -gift.coinPrice } }
        );
        res.status(409).json({ error: 'Duplicate gift transaction ignored.' });
        return;
      }
      throw err;
    }

    const recipientBonus = evalRes.newRecipientBalance - (recipientWallet?.balance ?? 0);
    await Promise.all([
      db.wallets.updateOne(
        { _id: recipientId },
        {
          $inc: { balance: recipientBonus, totalEarned: recipientBonus },
          $set: { updatedAt: nowIso },
        }
      ),
      db.gift_transactions.insertOne({
        _id: `gtx_${crypto.randomUUID().slice(0, 10)}`,
        giftId: gift._id,
        senderId,
        recipientId,
        coinPrice: gift.coinPrice,
        message,
        createdAt: nowIso,
      }),
      db.wallet_transactions.insertOne({
        _id: `wtx_${crypto.randomUUID().slice(0, 10)}`,
        userId: recipientId,
        type: 'GIFT_RECEIVED',
        amount: recipientBonus,
        title: `Gift from ${req.auth!.displayName.split(' ')[0]}`,
        subtitle: 'Today',
        createdAt: nowIso,
      }),
      dispatchNotification({
        userId: recipientId,
        category: 'GIFTS',
        type: 'GIFT_RECEIVED',
        actorId: senderId,
        title: `You received a ${gift.name} gift`,
        body: message || `${req.auth!.displayName.split(' ')[0]} sent you a ${gift.name} gift.`,
        targetRoute: '/wallet',
        createdAt: nowIso,
      }),
    ]);

    const result = {
      ok: true as const,
      giftName: gift.name,
      recipientName: recipient.displayName,
      newBalance: evalRes.newSenderBalance,
    };

    realtimeHub.broadcast({ type: 'GIFT_SENT', payload: result });
    res.json(result);
  })
);

const starsInvoiceSchema = z.object({
  packageCode: z.enum(['COINS_500', 'COINS_1200', 'COINS_3000']),
});

const COIN_PACKAGES = {
  COINS_500: { coins: 500, stars: 50, title: '500 NPost Coins' },
  COINS_1200: { coins: 1200, stars: 100, title: '1,200 NPost Coins' },
  COINS_3000: { coins: 3000, stars: 220, title: '3,000 NPost Coins' },
};

router.post(
  '/coins/create-stars-invoice',
  requireAuth,
  asyncHandler(async (req, res) => {
    const parsed = starsInvoiceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid coin package.' });
      return;
    }

    const config = await getPlatformConfig();
    const dynamicPackages = {
      COINS_500: { coins: 500, stars: config.coin_pack_500_stars, title: '500 NPost Coins' },
      COINS_1200: { coins: 1200, stars: config.coin_pack_1200_stars, title: '1,200 NPost Coins' },
      COINS_3000: { coins: 3000, stars: config.coin_pack_3000_stars, title: '3,000 NPost Coins' },
    };
    const pkg = dynamicPackages[parsed.data.packageCode];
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
  })
);

router.get(
  '/premium',
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getCollections();
    const subs = await db.premium_subscriptions
      .find({ userId: req.auth!.userId })
      .sort({ expiresAt: -1 })
      .limit(1)
      .toArray();
    const sub = subs[0];

    const isActive = Boolean(
      sub && sub.status === 'ACTIVE' && new Date(sub.expiresAt).getTime() > Date.now()
    );

    res.json({
      status: {
        isActive,
        plan: isActive ? sub!.plan : null,
        expiresAt: isActive ? sub!.expiresAt : null,
        autoRenew: isActive ? sub!.autoRenew : false,
        accentTheme: sub?.accentTheme ?? 'VIOLET_PRISM',
      },
      plans: Object.values(PREMIUM_PLANS),
      telegramStarsConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
    });
  })
);

const subscribeSchema = z.object({
  plan: z.enum(['WEEKLY', 'MONTHLY']),
  paymentMethod: z.enum(['COINS', 'TELEGRAM_STARS']).default('COINS'),
});

router.post(
  '/premium/subscribe',
  requireAuth,
  requireActiveAccount,
  asyncHandler(async (req, res) => {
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
    const db = await getCollections();
    const nowIso = new Date().toISOString();

    const debitRes = await db.wallets.updateOne(
      { _id: userId, balance: { $gte: coinCost } },
      { $inc: { balance: -coinCost, totalSpent: coinCost }, $set: { updatedAt: nowIso } }
    );

    if (debitRes.modifiedCount === 0) {
      const wallet = await db.wallets.findOne({ _id: userId });
      const shortfall = Math.max(1, coinCost - (wallet?.balance ?? 0));
      res.status(400).json({
        error: `Insufficient NPost Coins (${shortfall} short for ${coinCost} coin plan).`,
        shortfall,
      });
      return;
    }

    const activeSubs = await db.premium_subscriptions
      .find({ userId, status: 'ACTIVE' })
      .sort({ expiresAt: -1 })
      .limit(1)
      .toArray();
    const newExpiry = calculatePremiumExpiry(activeSubs[0]?.expiresAt ?? null, parsed.data.plan);

    await Promise.all([
      db.wallet_transactions.insertOne({
        _id: `wtx_${crypto.randomUUID().slice(0, 10)}`,
        userId,
        type: 'PREMIUM_SUBSCRIPTION',
        amount: -coinCost,
        title: `NPost Premium (${parsed.data.plan})`,
        subtitle: 'Today',
        createdAt: nowIso,
      }),
      db.premium_subscriptions.insertOne({
        _id: `prem_${crypto.randomUUID().slice(0, 10)}`,
        userId,
        plan: parsed.data.plan,
        status: 'ACTIVE',
        autoRenew: true,
        accentTheme: 'VIOLET_PRISM',
        startedAt: nowIso,
        expiresAt: newExpiry,
      }),
    ]);

    await invalidateUserSummaryCache(userId);
    res.json({ ok: true, plan: parsed.data.plan, expiresAt: newExpiry });
  })
);

router.post(
  '/premium/cancel',
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getCollections();
    await db.premium_subscriptions.updateMany(
      { userId: req.auth!.userId, status: 'ACTIVE' },
      { $set: { autoRenew: false } }
    );
    res.json({ ok: true });
  })
);

router.get(
  '/notifications',
  requireAuth,
  asyncHandler(async (req, res) => {
    const category = String(req.query.category || 'ALL').toUpperCase();
    const db = await getCollections();
    const filter: Record<string, unknown> = { userId: req.auth!.userId };
    if (category !== 'ALL') {
      filter.category = category;
    }

    const rows = await db.notifications.find(filter).sort({ createdAt: -1 }).limit(40).toArray();

    const invIds = rows.map((r) => r.invitationId).filter((id): id is string => Boolean(id));
    const actorIds = rows.map((r) => r.actorId).filter((id): id is string => Boolean(id));
    const [invitations, actorMap] = await Promise.all([
      invIds.length > 0
        ? db.streak_invitations.find({ _id: { $in: invIds } }).toArray()
        : Promise.resolve([]),
      getPublicUserSummariesBatch(actorIds),
    ]);
    const invStatusMap = new Map(invitations.map((i) => [i._id, i.status]));

    const notifications: NotificationDTO[] = rows.map((r) => ({
      id: r._id,
      category: r.category,
      type: r.type,
      actor: r.actorId ? (actorMap.get(r.actorId) ?? null) : null,
      title: r.title,
      body: r.body,
      actionRequired:
        r.invitationId && r.invitationType
          ? {
              invitationId: r.invitationId,
              invitationType: r.invitationType,
              status: invStatusMap.get(r.invitationId) ?? 'PENDING',
            }
          : null,
      targetRoute: r.targetRoute,
      isRead: r.isRead,
      createdAt: r.createdAt,
    }));

    const unreadCount = notifications.filter((n) => !n.isRead).length;
    res.json({ notifications, unreadCount });
  })
);

router.post(
  '/notifications/read-all',
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getCollections();
    await db.notifications.updateMany({ userId: req.auth!.userId }, { $set: { isRead: true } });
    res.json({ ok: true });
  })
);

router.post(
  '/notifications/:id/read',
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getCollections();
    await db.notifications.updateOne(
      { _id: String(req.params.id), userId: req.auth!.userId },
      { $set: { isRead: true } }
    );
    res.json({ ok: true });
  })
);

router.get(
  '/settings',
  requireAuth,
  asyncHandler(async (req, res) => {
    const db = await getCollections();
    const [row, user] = await Promise.all([
      db.user_settings.findOne({ _id: req.auth!.userId }),
      db.users.findOne({ _id: req.auth!.userId }),
    ]);
    res.json({
      settings: {
        privacyProfileVisibility: row?.privacyProfileVisibility || 'PUBLIC',
        showStreakOnProfile: row?.showStreakOnProfile ?? true,
        allowStreakInvites: row?.allowStreakInvites ?? true,
        notificationsSocial: row?.notificationsSocial ?? true,
        notificationsStreaks: row?.notificationsStreaks ?? true,
        notificationsGifts: row?.notificationsGifts ?? true,
        notificationsTelegramBot: row?.notificationsTelegramBot ?? true,
        streakReminderEnabled: row?.streakReminderEnabled ?? true,
        streakReminderTime:
          row?.streakReminderTime && isValidReminderTime(row.streakReminderTime)
            ? row.streakReminderTime
            : '20:00',
        timezone: user?.timezone || 'UTC',
        theme: row?.theme || 'OBSIDIAN_VIOLET',
        language: row?.language || 'en',
      },
    });
  })
);

const settingsSchema = z.object({
  privacyProfileVisibility: z.enum(['PUBLIC', 'FOLLOWERS_ONLY']).optional(),
  showStreakOnProfile: z.boolean().optional(),
  allowStreakInvites: z.boolean().optional(),
  notificationsSocial: z.boolean().optional(),
  notificationsStreaks: z.boolean().optional(),
  notificationsGifts: z.boolean().optional(),
  notificationsTelegramBot: z.boolean().optional(),
  streakReminderEnabled: z.boolean().optional(),
  streakReminderTime: z
    .string()
    .trim()
    .refine((val) => isValidReminderTime(val), 'Reminder time must use 24-hour HH:MM format.')
    .optional(),
  timezone: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine((val) => isValidIanaTimeZone(val), 'Invalid timezone.')
    .optional(),
  theme: z.enum(['OBSIDIAN_VIOLET', 'MIDNIGHT_DARK']).optional(),
  language: z.enum(['en', 'id']).optional(),
});

router.patch(
  '/settings',
  requireAuth,
  asyncHandler(async (req, res) => {
    const parsed = settingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings update.' });
      return;
    }
    const db = await getCollections();
    const userId = req.auth!.userId;
    const { timezone, ...settingsPatch } = parsed.data;

    const updateSet: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(settingsPatch)) {
      if (v !== undefined) updateSet[k] = v;
    }

    if (timezone !== undefined) {
      await db.users.updateOne({ _id: userId }, { $set: { timezone } });
    }

    if (parsed.data.streakReminderTime !== undefined) {
      const effectiveTz = timezone || req.auth!.timezone || 'UTC';
      const clock = getLocalClockParts(new Date(), effectiveTz);
      const [h, m] = parsed.data.streakReminderTime.split(':').map(Number);
      if (h * 60 + m > clock.minutesSinceMidnight) {
        // User rescheduled to a later time today -> allow today's reminder to fire at new time
        updateSet.lastStreakReminderDayKey = null;
      }
    }

    if (Object.keys(updateSet).length > 0) {
      await db.user_settings.updateOne(
        { _id: userId },
        {
          $set: updateSet,
          $setOnInsert: { _id: userId, userId },
        },
        { upsert: true }
      );
    }

    const [row, user] = await Promise.all([
      db.user_settings.findOne({ _id: userId }),
      db.users.findOne({ _id: userId }),
    ]);

    res.json({
      ok: true,
      settings: {
        privacyProfileVisibility: row?.privacyProfileVisibility || 'PUBLIC',
        showStreakOnProfile: row?.showStreakOnProfile ?? true,
        allowStreakInvites: row?.allowStreakInvites ?? true,
        notificationsSocial: row?.notificationsSocial ?? true,
        notificationsStreaks: row?.notificationsStreaks ?? true,
        notificationsGifts: row?.notificationsGifts ?? true,
        notificationsTelegramBot: row?.notificationsTelegramBot ?? true,
        streakReminderEnabled: row?.streakReminderEnabled ?? true,
        streakReminderTime:
          row?.streakReminderTime && isValidReminderTime(row.streakReminderTime)
            ? row.streakReminderTime
            : '20:00',
        timezone: user?.timezone || 'UTC',
        theme: row?.theme || 'OBSIDIAN_VIOLET',
        language: row?.language || 'en',
      },
    });
  })
);

router.post(
  '/settings/test-streak-reminder',
  requireAuth,
  rateLimit(6, 60_000),
  asyncHandler(async (req, res) => {
    const db = await getCollections();
    const userId = req.auth!.userId;
    const [user, settings] = await Promise.all([
      db.users.findOne({ _id: userId }),
      db.user_settings.findOne({ _id: userId }),
    ]);
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const reminderTime = settings?.streakReminderTime || '20:00';
    const tz = user.timezone || 'UTC';
    const isId = (settings?.language || 'en') === 'id';
    const title = isId ? 'Tes Pengingat Streak 🔥' : 'Test Streak Reminder 🔥';
    const body = isId
      ? `Pengingat harian aktif pukul ${reminderTime} (${tz}) + peringatan otomatis pukul 23:00 sebelum tengah malam.`
      : `Daily streak push set for ${reminderTime} (${tz}), plus an automatic 23:00 last-chance alert before midnight.`;

    const notif = await dispatchNotification({
      userId,
      category: 'STREAK',
      type: 'STREAK_DAILY_REMINDER',
      title,
      body,
      targetRoute: '/streak',
    });

    let botDelivered = false;
    let botError: string | undefined;
    if ((settings?.notificationsTelegramBot ?? true) && /^-?\d+$/.test(user.telegramId)) {
      const payload = buildTelegramNotificationPayload(notif, user.telegramId);
      const dm = await sendTelegramBotMessageDetailed(user.telegramId, payload);
      botDelivered = dm.ok;
      botError = dm.error;
    }

    res.json({ ok: true, botDelivered, botError, title, body, targetRoute: '/streak' });
  })
);

export default router;
