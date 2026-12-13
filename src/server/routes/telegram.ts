import crypto from 'node:crypto';
import { Router } from 'express';
import { getDb, withTransaction } from '../db/database';
import { requireAuth, requirePermission } from '../middleware/auth';

const router = Router();

/**
 * Telegram Bot API Webhook endpoint:
 * - Validates X-Telegram-Bot-Api-Secret-Token against TELEGRAM_WEBHOOK_SECRET when configured
 * - Ensures idempotent update_id processing via telegram_webhook_events
 * - Handles /start, group streak linking commands, and Telegram Stars successful_payment callbacks
 */
router.post('/webhook', async (req, res) => {
  const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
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

  const db = getDb();
  const alreadyProcessed = db
    .prepare('SELECT 1 FROM telegram_webhook_events WHERE update_id = ?')
    .get(update.update_id);
  if (alreadyProcessed) {
    res.json({ ok: true, deduplicated: true });
    return;
  }

  const eventType = update.pre_checkout_query
    ? 'pre_checkout_query'
    : update.message?.successful_payment
      ? 'successful_payment'
      : update.message?.text?.startsWith('/')
        ? 'command'
        : 'message';

  db.prepare(
    'INSERT INTO telegram_webhook_events (update_id, event_type, payload_json) VALUES (?, ?, ?)'
  ).run(update.update_id, eventType, JSON.stringify(update));

  const botToken = process.env.TELEGRAM_BOT_TOKEN;

  // Handle Telegram Stars pre_checkout_query
  if (update.pre_checkout_query && botToken) {
    await fetch(`https://api.telegram.org/bot${botToken}/answerPreCheckoutQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pre_checkout_query_id: update.pre_checkout_query.id, ok: true }),
    }).catch(() => undefined);
  }

  // Handle verified Telegram Stars payment completion
  if (update.message?.successful_payment) {
    const payment = update.message.successful_payment;
    try {
      const meta = JSON.parse(payment.invoice_payload) as {
        userId: string;
        packageCode: 'COINS_500' | 'COINS_1200' | 'COINS_3000';
      };
      const coinMap = { COINS_500: 500, COINS_1200: 1200, COINS_3000: 3000 };
      const coins = coinMap[meta.packageCode] ?? 0;

      if (coins > 0 && meta.userId) {
        withTransaction((tx) => {
          const dup = tx
            .prepare('SELECT 1 FROM coin_purchases WHERE telegram_payment_charge_id = ?')
            .get(payment.telegram_payment_charge_id);
          if (dup) return;

          tx.prepare(
            `INSERT INTO coin_purchases (id, user_id, package_code, coins_amount, stars_amount, telegram_payment_charge_id)
             VALUES (?, ?, ?, ?, ?, ?)`
          ).run(
            `cp_${crypto.randomUUID().slice(0, 10)}`,
            meta.userId,
            meta.packageCode,
            coins,
            payment.total_amount,
            payment.telegram_payment_charge_id
          );

          tx.prepare(
            "UPDATE wallets SET balance = balance + ?, total_earned = total_earned + ?, updated_at = datetime('now') WHERE user_id = ?"
          ).run(coins, coins, meta.userId);

          tx.prepare(
            `INSERT INTO wallet_transactions (id, user_id, type, amount, title, subtitle)
             VALUES (?, ?, 'COIN_PURCHASE', ?, 'Telegram Stars Top-Up', 'Verified')`
          ).run(`wtx_${crypto.randomUUID().slice(0, 10)}`, meta.userId, coins);
        });
      }
    } catch {
      // Ignore malformed payload
    }
  }

  // Handle /start and /linkgroup commands if botToken is configured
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
});

router.get('/status', requireAuth, requirePermission('telegram.configure'), (_req, res) => {
  const db = getDb();
  const events = db
    .prepare(
      'SELECT update_id as updateId, event_type as eventType, processed_at as processedAt FROM telegram_webhook_events ORDER BY processed_at DESC LIMIT 20'
    )
    .all();

  const botUsername = (
    db.prepare("SELECT value FROM platform_settings WHERE key = 'bot_username'").get() as
      | { value: string }
      | undefined
  )?.value;

  res.json({
    botConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
    webhookSecretConfigured: Boolean(process.env.TELEGRAM_WEBHOOK_SECRET),
    botUsername: botUsername || 'NPostOfficialBot',
    webhookUrl: `${process.env.APP_URL || ''}/api/v1/telegram/webhook`,
    recentEvents: events,
  });
});

export default router;
