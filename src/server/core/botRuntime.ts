import { getCollections } from '../db/database';
import { getPublicAppBaseUrl, getTelegramBotToken } from './notifications';
import { processDueDailyStreakReminders } from './reminderService';
import {
  deleteTelegramWebhook,
  getTelegramBotDiagnostics,
  processTelegramUpdateIdempotently,
  syncTelegramBotCommands,
  type TelegramUpdatePayload,
} from './telegramBot';

let pollingActive = false;
let pollingLoopPromise: Promise<void> | null = null;
let reminderTimer: ReturnType<typeof setInterval> | null = null;
let runtimeStarted = false;

export function isTelegramPollingActive(): boolean {
  return pollingActive;
}

function isLocalhostUrl(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:|\/|$)/i.test(url);
}

async function pollTelegramUpdatesLoop(botToken: string): Promise<void> {
  let offset = 0;
  while (pollingActive) {
    try {
      const params = new URLSearchParams({
        timeout: '20',
        allowed_updates: JSON.stringify(['message', 'callback_query', 'pre_checkout_query']),
      });
      if (offset > 0) {
        params.set('offset', String(offset));
      }

      const res = await fetch(
        `https://api.telegram.org/bot${botToken}/getUpdates?${params.toString()}`,
        {
          method: 'GET',
          signal: AbortSignal.timeout(25000),
        }
      );

      if (!pollingActive) break;

      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error_code?: number;
        description?: string;
        result?: TelegramUpdatePayload[];
      };

      if (!res.ok || !json.ok) {
        // 409 Conflict means a webhook was activated elsewhere — yield gracefully
        if (json.error_code === 409 || /webhook is active/i.test(json.description || '')) {
          console.info('[npost-bot] Webhook activated externally; pausing getUpdates polling.');
          pollingActive = false;
          break;
        }
        console.warn(`[npost-bot] getUpdates failed: ${json.description || res.statusText}`);
        await new Promise((r) => setTimeout(r, 4000));
        continue;
      }

      const updates = Array.isArray(json.result) ? json.result : [];
      for (const update of updates) {
        if (typeof update.update_id === 'number' && update.update_id >= offset) {
          offset = update.update_id + 1;
        }
        try {
          await processTelegramUpdateIdempotently(update, { botToken });
        } catch (err) {
          console.warn(
            '[npost-bot] Failed processing polled update:',
            err instanceof Error ? err.message : err
          );
        }
      }
    } catch (err) {
      if (!pollingActive) break;
      const msg = err instanceof Error ? err.message : String(err);
      if (!/abort|timeout/i.test(msg)) {
        console.warn(`[npost-bot] Polling network error: ${msg}`);
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

export function startBotPollingLoop(botTokenOverride?: string): boolean {
  const botToken = botTokenOverride ?? getTelegramBotToken();
  if (!botToken) return false;
  if (pollingActive) return true;
  pollingActive = true;
  console.info('[npost-bot] Starting Telegram getUpdates long-polling loop...');
  pollingLoopPromise = pollTelegramUpdatesLoop(botToken).finally(() => {
    pollingActive = false;
    pollingLoopPromise = null;
  });
  return true;
}

export function stopBotPollingLoop(): void {
  pollingActive = false;
}

async function ensureBotConnectivity(): Promise<void> {
  const botToken = getTelegramBotToken();
  if (!botToken) {
    console.info('[npost-bot] TELEGRAM_BOT_TOKEN not configured; bot listener inactive.');
    return;
  }

  const db = await getCollections();
  const diag = await getTelegramBotDiagnostics({ botToken });

  if (diag.botUsername) {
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

  await syncTelegramBotCommands({ botToken }).catch(() => false);

  const forcePolling = process.env.TELEGRAM_POLLING === 'true';
  if (forcePolling) {
    if (diag.webhookInfo?.url) {
      await deleteTelegramWebhook({ botToken });
    }
    startBotPollingLoop(botToken);
    return;
  }

  const existingWebhookUrl = diag.webhookInfo?.url || '';
  if (!existingWebhookUrl) {
    const publicBase = getPublicAppBaseUrl();
    if (publicBase && !isLocalhostUrl(publicBase)) {
      const targetWebhook = `${publicBase}/api/v1/telegram/webhook`;
      const secret = (process.env.TELEGRAM_WEBHOOK_SECRET || '')
        .trim()
        .replace(/^["']|["']$/g, '')
        .trim();
      const bodyPayload: Record<string, unknown> = {
        url: targetWebhook,
        allowed_updates: ['message', 'callback_query', 'pre_checkout_query'],
      };
      if (secret) bodyPayload.secret_token = secret;

      try {
        const res = await fetch(`https://api.telegram.org/bot${botToken}/setWebhook`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(bodyPayload),
          signal: AbortSignal.timeout(5000),
        });
        const json = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string };
        if (res.ok && json.ok) {
          console.info(`[npost-bot] Auto-registered Telegram webhook: ${targetWebhook}`);
          return;
        }
        console.warn(`[npost-bot] Auto-setWebhook failed (${json.description || res.statusText}); falling back to polling.`);
      } catch (err) {
        console.warn(
          '[npost-bot] Auto-setWebhook error; falling back to polling:',
          err instanceof Error ? err.message : err
        );
      }
    }

    startBotPollingLoop(botToken);
    return;
  }

  console.info(`[npost-bot] Telegram webhook already active: ${existingWebhookUrl}`);
}

/**
 * Starts background Telegram Bot connectivity (webhook verification / polling fallback)
 * and the 60-second daily streak reminder scheduler on long-lived Node servers.
 */
export function startNodeBackgroundServices(): void {
  if (runtimeStarted || process.env.VERCEL || process.env.NODE_ENV === 'test') {
    return;
  }
  runtimeStarted = true;

  setTimeout(() => {
    ensureBotConnectivity().catch((err) => {
      console.warn('[npost-bot] Startup check error:', err instanceof Error ? err.message : err);
    });
  }, 1500);

  setTimeout(() => {
    processDueDailyStreakReminders().catch((err) => {
      console.warn('[npost-reminders] Initial run error:', err instanceof Error ? err.message : err);
    });
  }, 6000);

  reminderTimer = setInterval(() => {
    processDueDailyStreakReminders().catch((err) => {
      console.warn('[npost-reminders] Scheduled run error:', err instanceof Error ? err.message : err);
    });
  }, 60_000);

  if (typeof reminderTimer.unref === 'function') {
    reminderTimer.unref();
  }
}
