import crypto from 'node:crypto';
import { Router } from 'express';
import { getCollections, isDuplicateKeyError } from '../db/database';
import { asyncHandler, requireAuth, requirePermission } from '../middleware/auth';
import { dispatchNotification, getTelegramBotToken } from '../core/notifications';
import {
  BOT_COMMAND_DEFINITIONS,
  handleTelegramWebhookUpdate,
  syncTelegramBotCommands,
  type TelegramUpdatePayload,
} from '../core/telegramBot';

const router = Router();

/**
 * Telegram Bot API Webhook endpoint:
 * - Validates X-Telegram-Bot-Api-Secret-Token against TELEGRAM_WEBHOOK_SECRET when configured
 * - Ensures idempotent update_id processing via telegram_webhook_events
 * - Handles interactive commands, inline callback queries, and Telegram Stars successful_payment callbacks
 */
router.post(
  '/webhook',
  asyncHandler(async (req, res) => {
    const expectedSecret = (process.env.TELEGRAM_WEBHOOK_SECRET || '')
      .trim()
      .replace(/^["']|["']$/g, '')
      .trim();
    if (expectedSecret) {
      const provided = String(req.headers['x-telegram-bot-api-secret-token'] || '');
      const a = Buffer.from(provided);
      const b = Buffer.from(expectedSecret);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        res.status(401).json({ error: 'Invalid Telegram webhook secret.' });
        return;
      }
    }

    const update = req.body as TelegramUpdatePayload;

    if (!update || typeof update.update_id !== 'number') {
      res.status(400).json({ error: 'Invalid Telegram update payload.' });
      return;
    }

    const db = await getCollections();
    const eventType = update.pre_checkout_query
      ? 'pre_checkout_query'
      : update.message?.successful_payment
        ? 'successful_payment'
        : update.callback_query
          ? 'callback_query'
          : update.message?.text?.startsWith('/')
            ? 'command'
            : 'message';

    try {
      await db.telegram_webhook_events.insertOne({
        _id: String(update.update_id),
        updateId: update.update_id,
        eventType,
        payload: update,
        processedAt: new Date().toISOString(),
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        res.json({ ok: true, deduplicated: true });
        return;
      }
      throw err;
    }

    const botToken = getTelegramBotToken();

    if (update.pre_checkout_query && botToken) {
      await fetch(`https://api.telegram.org/bot${botToken}/answerPreCheckoutQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pre_checkout_query_id: update.pre_checkout_query.id, ok: true }),
      }).catch(() => undefined);
    }

    if (update.message?.successful_payment) {
      const payment = update.message.successful_payment;
      try {
        const meta = JSON.parse(payment.invoice_payload) as {
          userId: string;
          packageCode: 'COINS_500' | 'COINS_1200' | 'COINS_3000';
        };
        const coinMap = { COINS_500: 500, COINS_1200: 1200, COINS_3000: 3000 };
        const coins = coinMap[meta.packageCode] ?? 0;

        if (coins > 0 && meta.userId && payment.telegram_payment_charge_id) {
          const dup = await db.coin_purchases.findOne({
            telegramPaymentChargeId: payment.telegram_payment_charge_id,
          });
          if (!dup) {
            const nowIso = new Date().toISOString();
            await db.coin_purchases.insertOne({
              _id: `cp_${crypto.randomUUID().slice(0, 10)}`,
              userId: meta.userId,
              packageCode: meta.packageCode,
              coinsAmount: coins,
              starsAmount: payment.total_amount,
              telegramPaymentChargeId: payment.telegram_payment_charge_id,
              status: 'COMPLETED',
              createdAt: nowIso,
            });

            await db.wallets.updateOne(
              { _id: meta.userId },
              {
                $inc: { balance: coins, totalEarned: coins },
                $set: { updatedAt: nowIso },
              }
            );

            await db.wallet_transactions.insertOne({
              _id: `wtx_${crypto.randomUUID().slice(0, 10)}`,
              userId: meta.userId,
              type: 'COIN_PURCHASE',
              amount: coins,
              title: 'Telegram Stars Top-Up',
              subtitle: 'Verified',
              createdAt: nowIso,
            });

            await dispatchNotification({
              userId: meta.userId,
              category: 'SYSTEM',
              type: 'COIN_TOPUP',
              title: `+${coins.toLocaleString()} NPost Coins ditambahkan!`,
              body: 'Pembelian koin via Telegram Stars berhasil diverifikasi.',
              targetRoute: '/wallet',
              createdAt: nowIso,
            });
          }
        }
      } catch {
        // Ignore malformed payload
      }
    }

    const handled = await handleTelegramWebhookUpdate(update, { botToken });
    res.json({ ok: true, eventType: handled.eventType || eventType, action: handled.handledAction });
  })
);

router.post(
  '/setup-commands',
  requireAuth,
  requirePermission('telegram.configure'),
  asyncHandler(async (_req, res) => {
    const botToken = getTelegramBotToken();
    if (!botToken) {
      res.status(400).json({ error: 'TELEGRAM_BOT_TOKEN is not configured.' });
      return;
    }

    const ok = await syncTelegramBotCommands({ botToken });
    if (!ok) {
      res.status(502).json({ error: 'Failed to sync commands with Telegram Bot API.' });
      return;
    }
    res.json({ ok: true, commands: BOT_COMMAND_DEFINITIONS });
  })
);

router.post(
  '/setup-webhook',
  requireAuth,
  requirePermission('telegram.configure'),
  asyncHandler(async (req, res) => {
    const botToken = getTelegramBotToken();
    if (!botToken) {
      res.status(400).json({ error: 'TELEGRAM_BOT_TOKEN is not configured.' });
      return;
    }

    const baseUrl = String(req.body?.appUrl || process.env.APP_URL || '')
      .trim()
      .replace(/\/+$/, '');
    if (!baseUrl.startsWith('https://')) {
      res.status(400).json({
        error: 'A public https:// APP_URL is required to register a Telegram Bot webhook.',
      });
      return;
    }

    const webhookUrl = `${baseUrl}/api/v1/telegram/webhook`;
    const secret = (process.env.TELEGRAM_WEBHOOK_SECRET || '')
      .trim()
      .replace(/^["']|["']$/g, '')
      .trim();

    const bodyPayload: Record<string, unknown> = {
      url: webhookUrl,
      allowed_updates: ['message', 'callback_query', 'pre_checkout_query'],
    };
    if (secret) {
      bodyPayload.secret_token = secret;
    }

    const tgRes = await fetch(`https://api.telegram.org/bot${botToken}/setWebhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyPayload),
      signal: AbortSignal.timeout(5000),
    });
    const tgJson = (await tgRes.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    if (!tgRes.ok || !tgJson.ok) {
      res.status(502).json({ error: tgJson.description || 'Failed to register webhook with Telegram.' });
      return;
    }

    await syncTelegramBotCommands({ botToken }).catch(() => false);
    res.json({ ok: true, webhookUrl });
  })
);

router.get(
  '/status',
  requireAuth,
  requirePermission('telegram.configure'),
  asyncHandler(async (_req, res) => {
    const db = await getCollections();
    const [events, botSetting] = await Promise.all([
      db.telegram_webhook_events.find().sort({ processedAt: -1 }).limit(20).toArray(),
      db.platform_settings.findOne({ _id: 'bot_username' }),
    ]);

    res.json({
      botConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
      webhookSecretConfigured: Boolean(process.env.TELEGRAM_WEBHOOK_SECRET),
      botUsername:
        (process.env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, '') ||
        botSetting?.value ||
        '',
      webhookUrl: `${process.env.APP_URL || ''}/api/v1/telegram/webhook`,
      commands: BOT_COMMAND_DEFINITIONS,
      recentEvents: events.map((e) => ({
        updateId: e.updateId,
        eventType: e.eventType,
        processedAt: e.processedAt,
      })),
    });
  })
);

export default router;
