import crypto from 'node:crypto';
import { Router } from 'express';
import { getCollections } from '../db/database';
import { asyncHandler, requireAuth, requirePermission } from '../middleware/auth';
import {
  getPublicAppBaseUrl,
  getTelegramBotToken,
  sendTelegramBotMessageDetailed,
} from '../core/notifications';
import {
  BOT_COMMAND_DEFINITIONS,
  deleteTelegramWebhook,
  getTelegramBotDiagnostics,
  processTelegramUpdateIdempotently,
  syncTelegramBotCommands,
  type TelegramUpdatePayload,
} from '../core/telegramBot';
import {
  isTelegramPollingActive,
  startBotPollingLoop,
  stopBotPollingLoop,
} from '../core/botRuntime';
import { processDueDailyStreakReminders } from '../core/reminderService';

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
        console.warn('[npost-bot] Rejected webhook request: X-Telegram-Bot-Api-Secret-Token mismatch.');
        res.status(401).json({ error: 'Invalid Telegram webhook secret.' });
        return;
      }
    }

    const update = req.body as TelegramUpdatePayload;
    if (!update || typeof update.update_id !== 'number') {
      res.status(400).json({ error: 'Invalid Telegram update payload.' });
      return;
    }

    const result = await processTelegramUpdateIdempotently(update);
    res.json(result);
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
    res.json({
      ok: true,
      commandCount: BOT_COMMAND_DEFINITIONS.length,
      commands: BOT_COMMAND_DEFINITIONS,
    });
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

    const explicitBase = String(req.body?.appUrl || '')
      .trim()
      .replace(/^["']|["']$/g, '')
      .trim()
      .replace(/\/+$/, '');
    const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0]?.trim();
    const requestHost = req.get('host');
    const inferredHttpsOrigin =
      (forwardedProto === 'https' || req.protocol === 'https') && requestHost
        ? `https://${requestHost}`
        : '';

    const baseUrl =
      (explicitBase.startsWith('https://') ? explicitBase : '') ||
      getPublicAppBaseUrl() ||
      inferredHttpsOrigin;

    if (!baseUrl.startsWith('https://')) {
      res.status(400).json({
        error: 'A public https:// URL is required to register a Telegram Bot webhook.',
      });
      return;
    }

    stopBotPollingLoop();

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

router.post(
  '/setup-polling',
  requireAuth,
  requirePermission('telegram.configure'),
  asyncHandler(async (_req, res) => {
    const botToken = getTelegramBotToken();
    if (!botToken) {
      res.status(400).json({ error: 'TELEGRAM_BOT_TOKEN is not configured.' });
      return;
    }
    if (process.env.VERCEL) {
      res.status(400).json({
        error: 'Polling mode is only available on long-lived Node servers. Use Register Webhook on Vercel.',
      });
      return;
    }

    const del = await deleteTelegramWebhook({ botToken });
    if (!del.ok) {
      res.status(502).json({ error: del.error || 'Failed to clear Telegram webhook.' });
      return;
    }
    const started = startBotPollingLoop(botToken);
    res.json({ ok: started, pollingActive: isTelegramPollingActive() });
  })
);

router.post(
  '/test-bot',
  requireAuth,
  requirePermission('telegram.configure'),
  asyncHandler(async (req, res) => {
    const botToken = getTelegramBotToken();
    if (!botToken) {
      res.status(400).json({ error: 'TELEGRAM_BOT_TOKEN is not configured.' });
      return;
    }

    const db = await getCollections();
    const authUser = await db.users.findOne({ _id: req.auth!.userId });
    const targetChatId = String(req.body?.chatId || authUser?.telegramId || '').trim();
    if (!/^-?\d+$/.test(targetChatId)) {
      res.status(400).json({ error: 'Valid numeric Telegram chat ID is required.' });
      return;
    }

    const result = await sendTelegramBotMessageDetailed(
      targetChatId,
      {
        parse_mode: 'HTML',
        text:
          `✅ <b>NPost Bot Test Successful</b>\n\n` +
          `Bot connection is active and able to deliver commands and streak reminders to your Telegram chat.`,
        reply_markup: {
          inline_keyboard: [[{ text: '🔥 My Streaks', callback_data: 'cmd:streaks' }]],
        },
      },
      { botToken }
    );

    if (!result.ok) {
      res.status(502).json({
        error: result.error || 'Telegram rejected the test message. Make sure you have sent /start to the bot first.',
      });
      return;
    }

    res.json({ ok: true, chatId: targetChatId });
  })
);

router.get(
  '/status',
  requireAuth,
  requirePermission('telegram.configure'),
  asyncHandler(async (_req, res) => {
    const db = await getCollections();
    const botToken = getTelegramBotToken();
    const [events, botSetting, diag] = await Promise.all([
      db.telegram_webhook_events.find().sort({ processedAt: -1 }).limit(20).toArray(),
      db.platform_settings.findOne({ _id: 'bot_username' }),
      botToken ? getTelegramBotDiagnostics({ botToken }) : Promise.resolve(null),
    ]);

    if (diag?.botUsername && diag.botUsername !== botSetting?.value) {
      await db.platform_settings
        .updateOne(
          { _id: 'bot_username' },
          {
            $set: {
              key: 'bot_username',
              value: diag.botUsername,
              updatedBy: 'system',
              updatedAt: new Date().toISOString(),
            },
          },
          { upsert: true }
        )
        .catch(() => undefined);
    }

    const configuredAppUrl = getPublicAppBaseUrl() || '';
    res.json({
      botConfigured: Boolean(botToken),
      botReachable: diag?.botReachable ?? false,
      botId: diag?.botId ?? null,
      botError: diag?.botError ?? null,
      webhookSecretConfigured: Boolean(
        (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim().replace(/^["']|["']$/g, '').trim()
      ),
      botUsername:
        (process.env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, '') ||
        diag?.botUsername ||
        botSetting?.value ||
        '',
      configuredAppUrl,
      webhookUrl: configuredAppUrl ? `${configuredAppUrl}/api/v1/telegram/webhook` : '',
      liveWebhook: diag?.webhookInfo ?? null,
      pollingActive: isTelegramPollingActive(),
      isServerless: Boolean(process.env.VERCEL),
      commands: BOT_COMMAND_DEFINITIONS,
      recentEvents: events.map((e) => ({
        updateId: e.updateId,
        eventType: e.eventType,
        processedAt: e.processedAt,
      })),
    });
  })
);

const runRemindersCron = asyncHandler(async (req, res, next) => {
  const cronSecret = (process.env.CRON_SECRET || '').trim();
  const authHeader = String(req.headers.authorization || '');
  if (cronSecret && authHeader === `Bearer ${cronSecret}`) {
    const result = await processDueDailyStreakReminders();
    res.json({ ok: true, ...result });
    return;
  }
  next();
});

router.all(
  '/cron/daily-reminders',
  runRemindersCron,
  requireAuth,
  requirePermission('telegram.configure'),
  asyncHandler(async (_req, res) => {
    const result = await processDueDailyStreakReminders();
    res.json({ ok: true, ...result });
  })
);

export default router;
