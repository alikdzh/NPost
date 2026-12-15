import { getCollections } from '../db/database';
import { escapeMongoRegex } from '../db/config';
import { getLocalDayKey } from './streakRules';
import { performBulkDailyCheckIn, respondToStreakInvitation } from './streakService';
import {
  escapeTelegramHtml,
  getMiniAppPublicUrl,
  getTelegramBotToken,
  sendTelegramBotMessage,
} from './notifications';

export interface TelegramUpdatePayload {
  update_id?: number;
  message?: {
    message_id?: number;
    chat?: { id: number; type: string; title?: string };
    from?: { id: number; first_name?: string; last_name?: string; username?: string };
    text?: string;
    successful_payment?: {
      currency: string;
      total_amount: number;
      invoice_payload: string;
      telegram_payment_charge_id: string;
    };
  };
  callback_query?: {
    id: string;
    from: { id: number; first_name?: string; username?: string };
    message?: { chat?: { id: number }; message_id?: number };
    data?: string;
  };
  pre_checkout_query?: { id: string };
}

export const BOT_COMMAND_DEFINITIONS = [
  { command: 'start', description: 'Open NPost Bot menu & Mini App' },
  { command: 'streak', description: 'View active Friend, Couple & Group streaks' },
  { command: 'checkin', description: 'Daily check-in all active streaks' },
  { command: 'wallet', description: 'Check NPost Coins balance & history' },
  { command: 'notifications', description: 'View unread notifications' },
  { command: 'profile', description: 'View your NPost profile & stats' },
  { command: 'find', description: 'Find user by @username, name, or Telegram ID' },
  { command: 'mute', description: 'Pause offline bot DM notifications' },
  { command: 'unmute', description: 'Enable offline bot DM notifications' },
  { command: 'help', description: 'Show all interactive bot commands' },
] as const;

function buildAppButtonRow(label: string, route = '/home'): Array<Record<string, unknown>> | null {
  const url = getMiniAppPublicUrl(route);
  if (!url) return null;
  return [{ text: label, web_app: { url } }];
}

function buildMainMenuKeyboard(): Array<Array<Record<string, unknown>>> {
  const rows: Array<Array<Record<string, unknown>>> = [];
  const openBtn = buildAppButtonRow('🚀 Open NPost Mini App', '/home');
  if (openBtn) rows.push(openBtn);
  rows.push([
    { text: '🔥 My Streaks', callback_data: 'cmd:streaks' },
    { text: '✅ Daily Check-In', callback_data: 'cmd:checkin' },
  ]);
  rows.push([
    { text: '🪙 Wallet & Coins', callback_data: 'cmd:wallet' },
    { text: '🔔 Notifications', callback_data: 'cmd:notifications' },
  ]);
  rows.push([
    { text: '👤 Profile', callback_data: 'cmd:profile' },
    { text: '❓ Help', callback_data: 'cmd:help' },
  ]);
  return rows;
}

export function parseTelegramCommand(rawText: string): { command: string; args: string } {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith('/')) return { command: '', args: '' };
  const spaceIdx = trimmed.indexOf(' ');
  const rawCmd = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase();
  const args = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1).trim();
  const atIdx = rawCmd.indexOf('@');
  const command = atIdx === -1 ? rawCmd : rawCmd.slice(0, atIdx);
  return { command, args };
}

async function callTelegramApi(
  method: string,
  body: Record<string, unknown>,
  options: { botToken?: string; fetchImpl?: typeof fetch } = {}
): Promise<boolean> {
  const botToken = options.botToken ?? getTelegramBotToken();
  if (!botToken) return false;
  const fetchFn = options.fetchImpl ?? fetch;
  try {
    const res = await fetchFn(`https://api.telegram.org/bot${botToken}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(4000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function syncTelegramBotCommands(
  options: { botToken?: string; fetchImpl?: typeof fetch } = {}
): Promise<boolean> {
  return callTelegramApi(
    'setMyCommands',
    { commands: BOT_COMMAND_DEFINITIONS },
    options
  );
}

async function buildStartMessage(telegramUserId: string, firstName?: string) {
  const db = await getCollections();
  const user = await db.users.findOne({ telegramId: telegramUserId });
  const greetingName = escapeTelegramHtml(user?.displayName || firstName || 'there');

  if (!user) {
    return {
      text:
        `👋 <b>Selamat datang di NPost, ${greetingName}!</b>\n\n` +
        `Akun kamu belum terhubung. Buka <b>NPost Mini App</b> satu kali untuk mengaktifkan akun, streak harian, wallet koin, dan notifikasi otomatis.`,
      reply_markup: { inline_keyboard: buildMainMenuKeyboard() },
    };
  }

  const wallet = await db.wallets.findOne({ _id: user._id });
  return {
    text:
      `✨ <b>Halo ${greetingName}! (@${escapeTelegramHtml(user.username)})</b>\n\n` +
      `🔥 Streak saat ini: <b>${user.currentStreakDays} hari</b> (Terpanjang: ${user.longestStreakDays})\n` +
      `🪙 Saldo Koin: <b>${(wallet?.balance ?? 0).toLocaleString()} NPost Coins</b>\n\n` +
      `Pilih menu di bawah atau ketik <code>/help</code> untuk melihat semua command bot:`,
    reply_markup: { inline_keyboard: buildMainMenuKeyboard() },
  };
}

async function buildHelpMessage() {
  return {
    text:
      `🤖 <b>NPost Bot Interactive Commands</b>\n\n` +
      `• <code>/start</code> — Menu utama & status akun\n` +
      `• <code>/streak</code> — Lihat status Friend, Couple & Group streak\n` +
      `• <code>/checkin</code> — Check-in harian semua streak aktif sekaligus\n` +
      `• <code>/wallet</code> — Cek saldo koin & riwayat transaksi terakhir\n` +
      `• <code>/notifications</code> — Lihat notifikasi yang belum dibaca\n` +
      `• <code>/profile</code> — Ringkasan profil NPost kamu\n` +
      `• <code>/find &lt;nama/id&gt;</code> — Cari user berdasarkan ID, @username, atau nama\n` +
      `• <code>/mute</code> / <code>/unmute</code> — Matikan atau aktifkan notifikasi DM bot\n\n` +
      `<i>Saat kamu tidak sedang membuka Mini App, notifikasi penting akan otomatis dikirim lewat chat ini.</i>`,
    reply_markup: { inline_keyboard: buildMainMenuKeyboard() },
  };
}

async function buildUnregisteredReply(firstName?: string) {
  const rows: Array<Array<Record<string, unknown>>> = [];
  const openBtn = buildAppButtonRow('🚀 Open NPost Mini App', '/home');
  if (openBtn) rows.push(openBtn);
  return {
    text:
      `👋 Halo ${escapeTelegramHtml(firstName || 'kamu')}! Akun NPost kamu belum terdaftar.\n` +
      `Buka <b>NPost Mini App</b> terlebih dahulu agar bot dapat mengakses streak, wallet, dan profilmu.`,
    ...(rows.length > 0 ? { reply_markup: { inline_keyboard: rows } } : {}),
  };
}

async function buildProfileReply(telegramUserId: string, firstName?: string) {
  const db = await getCollections();
  const user = await db.users.findOne({ telegramId: telegramUserId });
  if (!user) return buildUnregisteredReply(firstName);

  const [wallet, followers, following, postsCount] = await Promise.all([
    db.wallets.findOne({ _id: user._id }),
    db.follows.countDocuments({ followingId: user._id }),
    db.follows.countDocuments({ followerId: user._id }),
    db.posts.countDocuments({ authorId: user._id, moderationStatus: 'VISIBLE', isAnonymous: { $ne: true } }),
  ]);

  const rows: Array<Array<Record<string, unknown>>> = [];
  const btn = buildAppButtonRow('👤 Open Profile', '/profile');
  if (btn) rows.push(btn);
  rows.push([{ text: '⬅️ Main Menu', callback_data: 'cmd:menu' }]);

  return {
    text:
      `👤 <b>${escapeTelegramHtml(user.displayName)}</b> (<code>@${escapeTelegramHtml(user.username)}</code>)\n` +
      `🆔 Telegram ID: <code>${escapeTelegramHtml(user.telegramId)}</code>\n` +
      `🏷️ Role: <b>${escapeTelegramHtml(user.role)}</b>\n\n` +
      `🔥 Streak: <b>${user.currentStreakDays} hari</b> (Best: ${user.longestStreakDays})\n` +
      `🪙 Koin: <b>${(wallet?.balance ?? 0).toLocaleString()}</b>\n` +
      `📝 Posts: <b>${postsCount}</b> · 👥 Followers: <b>${followers}</b> · Following: <b>${following}</b>`,
    reply_markup: { inline_keyboard: rows },
  };
}

async function buildStreaksReply(telegramUserId: string, firstName?: string) {
  const db = await getCollections();
  const user = await db.users.findOne({ telegramId: telegramUserId });
  if (!user) return buildUnregisteredReply(firstName);

  const dayKey = getLocalDayKey(new Date(), user.timezone || 'UTC');
  const [friendRows, coupleRows, memberRows, checkinsToday] = await Promise.all([
    db.friend_streaks
      .find({ $or: [{ userAId: user._id }, { userBId: user._id }], status: 'ACTIVE' })
      .toArray(),
    db.couple_streaks
      .find({ $or: [{ userAId: user._id }, { userBId: user._id }], status: 'ACTIVE' })
      .toArray(),
    db.group_members.find({ userId: user._id }).toArray(),
    db.streak_checkins.find({ userId: user._id, dayKey }).toArray(),
  ]);

  const checkedSet = new Set(checkinsToday.map((c) => `${c.streakType}:${c.streakId}`));
  const partnerIds = Array.from(
    new Set([
      ...friendRows.map((r) => (r.userAId === user._id ? r.userBId : r.userAId)),
      ...coupleRows.map((r) => (r.userAId === user._id ? r.userBId : r.userAId)),
    ])
  );
  const groupIds = memberRows.map((m) => m.groupId);

  const [partners, groups] = await Promise.all([
    partnerIds.length > 0 ? db.users.find({ _id: { $in: partnerIds } }).toArray() : Promise.resolve([]),
    groupIds.length > 0 ? db.group_streaks.find({ _id: { $in: groupIds }, status: 'ACTIVE' }).toArray() : Promise.resolve([]),
  ]);
  const partnerMap = new Map(partners.map((p) => [p._id, p]));

  const lines: string[] = [];
  for (const c of coupleRows.slice(0, 5)) {
    const partner = partnerMap.get(c.userAId === user._id ? c.userBId : c.userAId);
    const done = checkedSet.has(`COUPLE:${c._id}`) ? '✅' : '⏳';
    lines.push(`${done} 💜 Couple × ${escapeTelegramHtml(partner?.displayName || 'Partner')}: <b>${c.currentDays}d</b>`);
  }
  for (const f of friendRows.slice(0, 6)) {
    const partner = partnerMap.get(f.userAId === user._id ? f.userBId : f.userAId);
    const done = checkedSet.has(`FRIEND:${f._id}`) ? '✅' : '⏳';
    lines.push(`${done} 🔥 Friend × ${escapeTelegramHtml(partner?.displayName || 'Friend')}: <b>${f.currentDays}d</b>`);
  }
  for (const g of groups.slice(0, 5)) {
    const done = checkedSet.has(`GROUP:${g._id}`) ? '✅' : '⏳';
    lines.push(`${done} 👥 Group ${escapeTelegramHtml(g.name)}: <b>${g.currentDays}d</b>`);
  }

  const rows: Array<Array<Record<string, unknown>>> = [];
  if (lines.length > 0) {
    rows.push([{ text: '✅ Check-In Semua Sekarang', callback_data: 'cmd:checkin' }]);
  }
  const openBtn = buildAppButtonRow('🔥 Open Streaks & Invite', '/streak');
  if (openBtn) rows.push(openBtn);
  rows.push([{ text: '⬅️ Main Menu', callback_data: 'cmd:menu' }]);

  return {
    text:
      lines.length === 0
        ? `🔥 <b>Belum ada streak aktif.</b>\n\nBuka tab <b>Streak</b> di Mini App untuk mengundang teman atau pasangan (bisa cari pakai Nama atau Telegram ID!).`
        : `🔥 <b>Active Streaks (${lines.length})</b>\n\n${lines.join('\n')}\n\n<i>✅ = sudah check-in hari ini · ⏳ = belum check-in</i>`,
    reply_markup: { inline_keyboard: rows },
  };
}

async function buildCheckinReply(telegramUserId: string, firstName?: string) {
  const db = await getCollections();
  const user = await db.users.findOne({ telegramId: telegramUserId });
  if (!user) return buildUnregisteredReply(firstName);
  if (user.status !== 'ACTIVE') {
    return { text: '⛔ Akun kamu sedang dibatasi dan tidak dapat melakukan check-in.' };
  }

  const summary = await performBulkDailyCheckIn({
    userId: user._id,
    timezone: user.timezone || 'UTC',
  });

  const rows: Array<Array<Record<string, unknown>>> = [
    [{ text: '🔥 Lihat Daftar Streak', callback_data: 'cmd:streaks' }],
  ];
  const openBtn = buildAppButtonRow('📱 Open Streaks', '/streak');
  if (openBtn) rows.push(openBtn);
  rows.push([{ text: '⬅️ Main Menu', callback_data: 'cmd:menu' }]);

  if (summary.totalActiveStreaks === 0) {
    return {
      text: `ℹ️ Kamu belum memiliki streak aktif untuk di-check-in. Mulai Friend, Couple, atau Group streak dulu di Mini App!`,
      reply_markup: { inline_keyboard: rows },
    };
  }

  if (summary.checkedNow === 0) {
    return {
      text: `✅ Semua <b>${summary.totalActiveStreaks}</b> streak aktifmu sudah check-in untuk hari ini! Mantap, pertahankan momentumnya.`,
      reply_markup: { inline_keyboard: rows },
    };
  }

  return {
    text:
      `🎉 <b>Daily Check-In Berhasil!</b>\n\n` +
      `✅ Checked in: <b>${summary.checkedNow}</b> streak\n` +
      `📈 Streak bertambah hari: <b>${summary.advancedCount}</b>\n` +
      `🪙 Koin didapat: <b>+${summary.totalCoinsAwarded.toLocaleString()} Coins</b>`,
    reply_markup: { inline_keyboard: rows },
  };
}

async function buildWalletReply(telegramUserId: string, firstName?: string) {
  const db = await getCollections();
  const user = await db.users.findOne({ telegramId: telegramUserId });
  if (!user) return buildUnregisteredReply(firstName);

  const [wallet, txs] = await Promise.all([
    db.wallets.findOne({ _id: user._id }),
    db.wallet_transactions.find({ userId: user._id }).sort({ createdAt: -1 }).limit(3).toArray(),
  ]);

  const txLines = txs.map((t) => {
    const sign = t.amount > 0 ? `+${t.amount}` : String(t.amount);
    return `• ${escapeTelegramHtml(t.title)}: <b>${sign}</b>`;
  });

  const rows: Array<Array<Record<string, unknown>>> = [];
  const openBtn = buildAppButtonRow('🪙 Open Wallet', '/wallet');
  if (openBtn) rows.push(openBtn);
  rows.push([{ text: '⬅️ Main Menu', callback_data: 'cmd:menu' }]);

  return {
    text:
      `🪙 <b>NPost Wallet</b>\n\n` +
      `Saldo: <b>${(wallet?.balance ?? 0).toLocaleString()} Coins</b>\n` +
      `Total Earned: ${(wallet?.totalEarned ?? 0).toLocaleString()} · Spent: ${(wallet?.totalSpent ?? 0).toLocaleString()}\n\n` +
      (txLines.length > 0 ? `<b>Transaksi Terakhir:</b>\n${txLines.join('\n')}` : '<i>Belum ada transaksi.</i>'),
    reply_markup: { inline_keyboard: rows },
  };
}

async function buildNotificationsReply(telegramUserId: string, firstName?: string) {
  const db = await getCollections();
  const user = await db.users.findOne({ telegramId: telegramUserId });
  if (!user) return buildUnregisteredReply(firstName);

  const [unreadRows, settings] = await Promise.all([
    db.notifications.find({ userId: user._id, isRead: false }).sort({ createdAt: -1 }).limit(5).toArray(),
    db.user_settings.findOne({ _id: user._id }),
  ]);

  const botEnabled = settings?.notificationsTelegramBot ?? true;
  const lines = unreadRows.map(
    (n) => `• <b>${escapeTelegramHtml(n.title)}</b> — ${escapeTelegramHtml(n.body)}`
  );

  const rows: Array<Array<Record<string, unknown>>> = [];
  if (unreadRows.length > 0) {
    rows.push([{ text: '✅ Tandai Semua Dibaca', callback_data: 'notif:read_all' }]);
  }
  rows.push([
    {
      text: botEnabled ? '🔕 Matikan Notif Bot' : '🔔 Aktifkan Notif Bot',
      callback_data: 'notif:toggle_bot',
    },
  ]);
  const openBtn = buildAppButtonRow('🔔 Open Notifications', '/notifications');
  if (openBtn) rows.push(openBtn);
  rows.push([{ text: '⬅️ Main Menu', callback_data: 'cmd:menu' }]);

  return {
    text:
      `🔔 <b>Notifikasi Belum Dibaca (${unreadRows.length})</b>\n` +
      `Status Bot DM saat offline: <b>${botEnabled ? 'Aktif 🔔' : 'Nonaktif 🔕'}</b>\n\n` +
      (lines.length > 0 ? lines.join('\n') : '<i>Semua notifikasi sudah dibaca!</i>'),
    reply_markup: { inline_keyboard: rows },
  };
}

async function buildFindUserReply(telegramUserId: string, query: string, firstName?: string) {
  const db = await getCollections();
  const user = await db.users.findOne({ telegramId: telegramUserId });
  if (!user) return buildUnregisteredReply(firstName);

  const q = query.trim();
  if (!q) {
    return {
      text: '🔍 Gunakan format: <code>/find nama_atau_id</code>\nContoh: <code>/find @budi</code> atau <code>/find 512345678</code>',
      reply_markup: { inline_keyboard: [[{ text: '⬅️ Main Menu', callback_data: 'cmd:menu' }]] },
    };
  }

  const normalized = q.replace(/^@+/, '');
  const safeRegex = escapeMongoRegex(normalized);
  const matches = await db.users
    .find({
      _id: { $ne: user._id },
      status: 'ACTIVE',
      $or: [
        { _id: q },
        { telegramId: { $regex: safeRegex, $options: 'i' } },
        { username: { $regex: safeRegex, $options: 'i' } },
        { displayName: { $regex: safeRegex, $options: 'i' } },
      ],
    })
    .limit(5)
    .toArray();

  const rows: Array<Array<Record<string, unknown>>> = [];
  const openBtn = buildAppButtonRow('🤝 Invite Streak di Mini App', '/streak');
  if (openBtn) rows.push(openBtn);
  rows.push([{ text: '⬅️ Main Menu', callback_data: 'cmd:menu' }]);

  if (matches.length === 0) {
    return {
      text: `🔍 Tidak ada user ditemukan untuk "<code>${escapeTelegramHtml(q)}</code>".`,
      reply_markup: { inline_keyboard: rows },
    };
  }

  const lines = matches.map(
    (m) =>
      `• <b>${escapeTelegramHtml(m.displayName)}</b> (@${escapeTelegramHtml(m.username)}) · ID: <code>${escapeTelegramHtml(m.telegramId)}</code>`
  );
  return {
    text: `🔍 <b>Hasil pencarian untuk "${escapeTelegramHtml(q)}":</b>\n\n${lines.join('\n')}\n\nBuka tab <b>Streak</b> di Mini App untuk langsung invite Friend / Couple streak.`,
    reply_markup: { inline_keyboard: rows },
  };
}

async function setBotNotificationToggle(
  telegramUserId: string,
  enabled: boolean | 'toggle',
  firstName?: string
) {
  const db = await getCollections();
  const user = await db.users.findOne({ telegramId: telegramUserId });
  if (!user) return buildUnregisteredReply(firstName);

  const current = await db.user_settings.findOne({ _id: user._id });
  const nextVal = enabled === 'toggle' ? !(current?.notificationsTelegramBot ?? true) : enabled;
  await db.user_settings.updateOne(
    { _id: user._id },
    {
      $set: { notificationsTelegramBot: nextVal },
      $setOnInsert: { _id: user._id, userId: user._id },
    },
    { upsert: true }
  );

  return {
    text: nextVal
      ? '🔔 <b>Notifikasi Bot DM diaktifkan.</b> Kamu akan menerima pesan bot saat ada notifikasi baru ketika sedang tidak membuka Mini App.'
      : '🔕 <b>Notifikasi Bot DM dijeda.</b> Ketik <code>/unmute</code> kapan saja untuk mengaktifkannya kembali.',
    reply_markup: { inline_keyboard: [[{ text: '⬅️ Main Menu', callback_data: 'cmd:menu' }]] },
  };
}

export async function handleTelegramWebhookUpdate(
  update: TelegramUpdatePayload,
  options: { botToken?: string; fetchImpl?: typeof fetch } = {}
): Promise<{ eventType: string; handledAction: string }> {
  const botToken = options.botToken ?? getTelegramBotToken();

  if (update.callback_query) {
    const cq = update.callback_query;
    const chatId = cq.message?.chat?.id ?? cq.from.id;
    const tgId = String(cq.from.id);
    const data = String(cq.data || '');
    let toastText = 'Done';
    let reply: Record<string, unknown> | null = null;

    if (data === 'cmd:menu') {
      reply = await buildStartMessage(tgId, cq.from.first_name);
    } else if (data === 'cmd:help') {
      reply = await buildHelpMessage();
    } else if (data === 'cmd:profile') {
      reply = await buildProfileReply(tgId, cq.from.first_name);
    } else if (data === 'cmd:streaks') {
      reply = await buildStreaksReply(tgId, cq.from.first_name);
    } else if (data === 'cmd:checkin') {
      reply = await buildCheckinReply(tgId, cq.from.first_name);
      toastText = 'Check-in processed!';
    } else if (data === 'cmd:wallet') {
      reply = await buildWalletReply(tgId, cq.from.first_name);
    } else if (data === 'cmd:notifications') {
      reply = await buildNotificationsReply(tgId, cq.from.first_name);
    } else if (data === 'notif:read_all') {
      const db = await getCollections();
      const user = await db.users.findOne({ telegramId: tgId });
      if (user) {
        await db.notifications.updateMany({ userId: user._id }, { $set: { isRead: true } });
      }
      toastText = 'All notifications marked as read';
      reply = await buildNotificationsReply(tgId, cq.from.first_name);
    } else if (data === 'notif:toggle_bot') {
      reply = await setBotNotificationToggle(tgId, 'toggle', cq.from.first_name);
      toastText = 'Bot notifications updated';
    } else if (data.startsWith('invite:accept:') || data.startsWith('invite:decline:')) {
      const action = data.startsWith('invite:accept:') ? 'ACCEPT' : 'DECLINE';
      const invitationId = data.replace(/^invite:(accept|decline):/, '');
      const db = await getCollections();
      const user = await db.users.findOne({ telegramId: tgId });
      if (!user) {
        toastText = 'Open Mini App first to register';
        reply = await buildUnregisteredReply(cq.from.first_name);
      } else {
        try {
          const outcome = await respondToStreakInvitation({
            invitationId,
            recipientUserId: user._id,
            action,
          });
          toastText = outcome.status === 'ACCEPTED' ? 'Streak invitation accepted!' : 'Invitation declined';
          reply = {
            text:
              outcome.status === 'ACCEPTED'
                ? `🎉 <b>Undangan ${outcome.invitationType} Streak diterima!</b>\nKetik <code>/streak</code> atau buka Mini App untuk mulai check-in bersama.`
                : `Invitation <b>${outcome.invitationType}</b> streak telah ditolak.`,
            reply_markup: { inline_keyboard: [[{ text: '🔥 Lihat Streak', callback_data: 'cmd:streaks' }]] },
          };
        } catch (err) {
          toastText = err instanceof Error ? err.message : 'Already handled';
          reply = { text: `ℹ️ ${escapeTelegramHtml(toastText)}` };
        }
      }
    }

    if (botToken) {
      await callTelegramApi(
        'answerCallbackQuery',
        { callback_query_id: cq.id, text: toastText },
        { botToken, fetchImpl: options.fetchImpl }
      );
      if (reply && chatId) {
        await sendTelegramBotMessage(
          chatId,
          { parse_mode: 'HTML', disable_web_page_preview: true, ...reply },
          { botToken, fetchImpl: options.fetchImpl }
        );
      }
    }

    return { eventType: 'callback_query', handledAction: data || 'callback' };
  }

  const msg = update.message;
  if (msg?.text && msg.chat && botToken) {
    const tgId = String(msg.from?.id ?? msg.chat.id);
    const { command, args } = parseTelegramCommand(msg.text);
    let reply: Record<string, unknown> | null = null;

    if (command === '/start') {
      if (args === 'streak' || args === 'streaks') {
        reply = await buildStreaksReply(tgId, msg.from?.first_name);
      } else if (args === 'wallet') {
        reply = await buildWalletReply(tgId, msg.from?.first_name);
      } else {
        reply = await buildStartMessage(tgId, msg.from?.first_name);
      }
    } else if (command === '/help') {
      reply = await buildHelpMessage();
    } else if (command === '/profile' || command === '/me') {
      reply = await buildProfileReply(tgId, msg.from?.first_name);
    } else if (command === '/streak' || command === '/streaks') {
      reply = await buildStreaksReply(tgId, msg.from?.first_name);
    } else if (command === '/checkin') {
      reply = await buildCheckinReply(tgId, msg.from?.first_name);
    } else if (command === '/wallet') {
      reply = await buildWalletReply(tgId, msg.from?.first_name);
    } else if (command === '/notifications' || command === '/notif') {
      reply = await buildNotificationsReply(tgId, msg.from?.first_name);
    } else if (command === '/find') {
      reply = await buildFindUserReply(tgId, args, msg.from?.first_name);
    } else if (command === '/mute' || command === '/mute_bot') {
      reply = await setBotNotificationToggle(tgId, false, msg.from?.first_name);
    } else if (command === '/unmute' || command === '/unmute_bot') {
      reply = await setBotNotificationToggle(tgId, true, msg.from?.first_name);
    } else if (msg.chat.type === 'private') {
      // Friendly interactive menu response on any non-command private chat message
      reply = await buildStartMessage(tgId, msg.from?.first_name);
    }

    if (reply) {
      await sendTelegramBotMessage(
        msg.chat.id,
        { parse_mode: 'HTML', disable_web_page_preview: true, ...reply },
        { botToken, fetchImpl: options.fetchImpl }
      );
      return { eventType: command ? 'command' : 'message', handledAction: command || 'menu' };
    }
  }

  return { eventType: 'message', handledAction: 'none' };
}
