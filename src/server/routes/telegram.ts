import crypto from 'node:crypto';
import { Router } from 'express';
import { getCollections, isDuplicateKeyError } from '../db/database';
import { asyncHandler, requireAuth, requirePermission } from '../middleware/auth';

const router = Router();

/**
 * Telegram Bot API Webhook endpoint:
 * - Validates X-Telegram-Bot-Api-Secret-Token against TELEGRAM_WEBHOOK_SECRET when configured
 * - Ensures idempotent update_id processing via telegram_webhook_events
 * - Handles /start and Telegram Stars successful_payment callbacks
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

    const update = req.body as {
      update_id?: number;
      message?: {
        chat?: { id: number; type: string; title?: string };
        from?: { id: number; first_name?: string; username?: string };
        text?: string;
        successful_payment?: {
          currency: string;
          total_amount: number;
          invoice_payload: string;
          telegram_payment_charge_id: string;
        };
      };
      pre_checkout_query?: { id: string };
    };

    if (!update || typeof update.update_id !== 'number') {
      res.status(400).json({ error: 'Invalid Telegram update payload.' });
      return;
    }

    const db = await getCollections();
    const eventType = update.pre_checkout_query
      ? 'pre_checkout_query'
      : update.message?.successful_payment
        ? 'successful_payment'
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

    const botToken = (process.env.TELEGRAM_BOT_TOKEN || '')
      .trim()
      .replace(/^["']|["']$/g, '')
      .trim();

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
          }
        }
      } catch {
        // Ignore malformed payload
      }
    }

    if (update.message?.text?.startsWith('/start') && update.message.chat && botToken) {
      const appUrl = process.env.APP_URL || 'https://t.me';
      await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: update.message.chat.id,
          text: 'Welcome to NPost! Build daily streaks with friends, couples, and groups inside Telegram.',
          reply_markup: {
            inline_keyboard: [[{ text: 'Open NPost Mini App', web_app: { url: appUrl } }]],
          },
        }),
      }).catch(() => undefined);
    }

    res.json({ ok: true, eventType });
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
      recentEvents: events.map((e) => ({
        updateId: e.updateId,
        eventType: e.eventType,
        processedAt: e.processedAt,
      })),
    });
  })
);

export default router;
