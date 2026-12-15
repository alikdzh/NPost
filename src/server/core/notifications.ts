import crypto from 'node:crypto';
import { getCollections } from '../db/database';
import type { NotificationDoc, UserDoc, UserSettingsDoc } from '../db/types';
import { realtimeHub } from '../ws';

export interface NotificationDispatchInput {
  userId: string;
  category: 'SOCIAL' | 'STREAK' | 'GIFTS' | 'SYSTEM';
  type: string;
  actorId?: string | null;
  title: string;
  body: string;
  invitationId?: string | null;
  invitationType?: 'COUPLE' | 'FRIEND' | 'GROUP' | null;
  targetRoute?: string | null;
  createdAt?: string;
}

export function escapeTelegramHtml(input: string): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function getTelegramBotToken(): string {
  return (process.env.TELEGRAM_BOT_TOKEN || '').trim().replace(/^["']|["']$/g, '').trim();
}

export function getMiniAppPublicUrl(targetRoute?: string | null): string | null {
  const rawBase = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (!rawBase.startsWith('https://')) return null;
  if (!targetRoute || !targetRoute.startsWith('/')) return rawBase;
  return `${rawBase}${targetRoute}`;
}

export function isUserOpeningMiniApp(
  user: Pick<UserDoc, 'miniAppActiveUntil'>,
  wsOnline: boolean,
  nowMs = Date.now()
): boolean {
  if (wsOnline) return true;
  if (!user.miniAppActiveUntil) return false;
  const untilMs = new Date(user.miniAppActiveUntil).getTime();
  return Number.isFinite(untilMs) && untilMs > nowMs;
}

export function isBotNotificationAllowed(
  settings: Partial<UserSettingsDoc> | null | undefined,
  category: NotificationDoc['category']
): boolean {
  if (settings && settings.notificationsTelegramBot === false) return false;
  if (!settings) return true;
  if (category === 'SOCIAL') return settings.notificationsSocial !== false;
  if (category === 'STREAK') return settings.notificationsStreaks !== false;
  if (category === 'GIFTS') return settings.notificationsGifts !== false;
  return true;
}

function resolveNotificationEmoji(type: string, category: NotificationDoc['category']): string {
  if (type === 'STREAK_INVITE' || type === 'GROUP_REMINDER' || category === 'STREAK') return '🔥';
  if (type === 'LIKE') return '❤️';
  if (type === 'COMMENT') return '💬';
  if (type === 'FOLLOW') return '👤';
  if (type === 'GIFT_RECEIVED' || category === 'GIFTS') return '🎁';
  if (type === 'COIN_TOPUP') return '🪙';
  if (type === 'ANNOUNCEMENT') return '📢';
  return '🔔';
}

export function buildTelegramNotificationPayload(
  notif: Pick<
    NotificationDoc,
    'category' | 'type' | 'title' | 'body' | 'invitationId' | 'invitationType' | 'targetRoute'
  >,
  chatId: string
): Record<string, unknown> {
  const icon = resolveNotificationEmoji(notif.type, notif.category);
  const titleHtml = escapeTelegramHtml(notif.title);
  const bodyHtml = notif.body ? `\n${escapeTelegramHtml(notif.body)}` : '';
  const text = `${icon} <b>${titleHtml}</b>${bodyHtml}\n\n<i>— Notifikasi NPost</i>`;

  const inlineKeyboard: Array<Array<Record<string, unknown>>> = [];
  if (notif.invitationId && notif.invitationType) {
    inlineKeyboard.push([
      { text: '✅ Accept', callback_data: `invite:accept:${notif.invitationId}` },
      { text: '❌ Decline', callback_data: `invite:decline:${notif.invitationId}` },
    ]);
  }

  const routeUrl = getMiniAppPublicUrl(notif.targetRoute || '/notifications');
  if (routeUrl) {
    inlineKeyboard.push([{ text: '📱 Open NPost Mini App', web_app: { url: routeUrl } }]);
  }

  const payload: Record<string, unknown> = {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  };
  if (inlineKeyboard.length > 0) {
    payload.reply_markup = { inline_keyboard: inlineKeyboard };
  }
  return payload;
}

export async function sendTelegramBotMessage(
  chatId: string | number,
  body: Record<string, unknown>,
  options: { botToken?: string; fetchImpl?: typeof fetch } = {}
): Promise<boolean> {
  const botToken = options.botToken ?? getTelegramBotToken();
  if (!botToken || !chatId) return false;
  const fetchFn = options.fetchImpl ?? fetch;

  try {
    const res = await fetchFn(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, chat_id: chatId }),
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function deliverTelegramNotificationsForOfflineUsers(
  docs: NotificationDoc[],
  options: { botToken?: string; fetchImpl?: typeof fetch } = {}
): Promise<number> {
  const botToken = options.botToken ?? getTelegramBotToken();
  if (!botToken || docs.length === 0) return 0;

  const db = await getCollections();
  const recipientIds = Array.from(new Set(docs.map((d) => d.userId)));
  const [users, settingsRows] = await Promise.all([
    db.users.find({ _id: { $in: recipientIds } }).toArray(),
    db.user_settings.find({ _id: { $in: recipientIds } }).toArray(),
  ]);

  const userMap = new Map(users.map((u) => [u._id, u]));
  const settingsMap = new Map(settingsRows.map((s) => [s._id, s]));
  const nowMs = Date.now();

  const tasks = docs.map(async (doc) => {
    const user = userMap.get(doc.userId);
    if (!user || user.status === 'BANNED') return false;
    if (!user.telegramId || !/^-?\d+$/.test(user.telegramId)) return false;

    const wsOnline = realtimeHub.isUserOnline(user._id);
    if (isUserOpeningMiniApp(user, wsOnline, nowMs)) return false;

    const settings = settingsMap.get(user._id);
    if (!isBotNotificationAllowed(settings, doc.category)) return false;

    const payload = buildTelegramNotificationPayload(doc, user.telegramId);
    return sendTelegramBotMessage(user.telegramId, payload, {
      botToken,
      fetchImpl: options.fetchImpl,
    });
  });

  const results = await Promise.allSettled(tasks);
  return results.filter((r) => r.status === 'fulfilled' && r.value === true).length;
}

export async function dispatchNotification(
  input: NotificationDispatchInput
): Promise<NotificationDoc> {
  const db = await getCollections();
  const doc: NotificationDoc = {
    _id: `n_${crypto.randomUUID().slice(0, 10)}`,
    userId: input.userId,
    category: input.category,
    type: input.type,
    actorId: input.actorId ?? null,
    title: input.title,
    body: input.body,
    invitationId: input.invitationId ?? null,
    invitationType: input.invitationType ?? null,
    targetRoute: input.targetRoute ?? null,
    isRead: false,
    createdAt: input.createdAt ?? new Date().toISOString(),
  };

  await db.notifications.insertOne(doc);
  realtimeHub.broadcast({ type: 'NOTIFICATION_NEW', payload: { userId: doc.userId } });
  await deliverTelegramNotificationsForOfflineUsers([doc]).catch(() => undefined);
  return doc;
}

export async function dispatchNotificationsBatch(
  inputs: NotificationDispatchInput[]
): Promise<NotificationDoc[]> {
  if (inputs.length === 0) return [];
  const db = await getCollections();
  const nowIso = new Date().toISOString();
  const docs: NotificationDoc[] = inputs.map((input) => ({
    _id: `n_${crypto.randomUUID().slice(0, 10)}`,
    userId: input.userId,
    category: input.category,
    type: input.type,
    actorId: input.actorId ?? null,
    title: input.title,
    body: input.body,
    invitationId: input.invitationId ?? null,
    invitationType: input.invitationType ?? null,
    targetRoute: input.targetRoute ?? null,
    isRead: false,
    createdAt: input.createdAt ?? nowIso,
  }));

  await db.notifications.insertMany(docs);
  for (const doc of docs) {
    realtimeHub.broadcast({ type: 'NOTIFICATION_NEW', payload: { userId: doc.userId } });
  }
  await deliverTelegramNotificationsForOfflineUsers(docs).catch(() => undefined);
  return docs;
}
