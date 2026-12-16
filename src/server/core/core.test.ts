import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  buildAnonymousAuthorSummary,
  canAssignRole,
  hasPermission,
  isEnvElevatedAdmin,
  parseTelegramIdAllowlist,
  resolveEnvAssignedRole,
  validateAndNormalizeUsername,
} from './rbac';
import { signSessionToken, verifySessionToken, verifyTelegramInitData } from './telegramAuth';
import {
  computeAdminStreakSync,
  computeDayGap,
  computeTimeRemainingBeforeMidnight,
  evaluateGroupCheckIn,
  evaluateManualStreakFreeze,
  evaluateMissedDayProtection,
  evaluatePairCheckIn,
  evaluateStreakReminderStages,
  getLocalClockParts,
  getLocalDayKey,
  getPreviousDayKey,
  isValidIanaTimeZone,
  isValidReminderTime,
  shouldSendDailyStreakReminder,
} from './streakRules';
import {
  calculatePremiumExpiry,
  evaluateGiftTransfer,
  evaluateStreakFreezePurchase,
} from './economyRules';
import {
  getDefaultPlatformConfig,
  resolvePlatformConfig,
  validateConfigUpdates,
} from './platformConfig';
import {
  isAllowedProfileMediaUrl,
  parseAndValidateImageDataUrl,
  parseAndValidateMediaBuffer,
  resolveTelegramLoginAvatarUpdate,
} from './mediaValidation';
import {
  buildFollowedNewPostNotificationContent,
  buildPartnerCheckInNotificationContent,
  buildStreakReminderNotificationContent,
  buildTelegramNotificationPayload,
  filterFollowerNotificationRecipients,
  getPublicAppBaseUrl,
  isBotNotificationAllowed,
  isUserOpeningMiniApp,
  sendTelegramBotMessage,
} from './notifications';
import { BOT_COMMAND_DEFINITIONS, parseTelegramCommand } from './telegramBot';
import {
  buildPostPngFilename,
  formatCardExportTimestamp,
  formatRelativeShortTime,
  partitionCardMedia,
  wrapTextLines,
} from '../../lib/postCardPngLayout';
import {
  canFitPostMediaBudget,
  computeScaledDimensions,
  formatBytesCompact,
  POST_IMAGE_COMPRESSION_PASSES,
  validatePostImageInput,
} from '../../lib/postImageCompressionRules';
import {
  cacheDelByPrefix,
  cacheGet,
  cacheGetOrSet,
  cacheSet,
  clearCacheForTests,
  getCacheStats,
} from './cache';
import {
  computePercentile,
  getPerformanceSnapshot,
  normalizeMetricsRoute,
  recordApiLatency,
  recordClientVitals,
  recordDbLatency,
  resetPerformanceMetricsForTests,
  summarizeLatencySamples,
} from './perfMetrics';

function buildSignedInitData(
  userObj: Record<string, unknown>,
  botToken: string,
  authDate: number
): string {
  const params = new URLSearchParams();
  params.set('auth_date', String(authDate));
  params.set('query_id', 'AAHdF6IQAAAAAN0XohDhrOrc');
  params.set('user', JSON.stringify(userObj));

  const pairs = Array.from(params.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = crypto.createHmac('sha256', secret).update(pairs).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

test('Telegram initData verification accepts valid HMAC-SHA256 payload and rejects tampered/expired', () => {
  const botToken = '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11';
  const now = 1_760_000_000;
  const validInitData = buildSignedInitData(
    { id: 9001, first_name: 'Nadia', username: 'nadiaanindya', is_premium: true },
    botToken,
    now - 120
  );

  const ok = verifyTelegramInitData(validInitData, botToken, { nowSeconds: now });
  assert.equal(ok.valid, true);
  assert.equal(ok.user?.id, 9001);
  assert.equal(ok.user?.username, 'nadiaanindya');

  const tampered = validInitData.replace('nadiaanindya', 'evil_actor');
  const badSig = verifyTelegramInitData(tampered, botToken, { nowSeconds: now });
  assert.equal(badSig.valid, false);

  const expired = buildSignedInitData(
    { id: 9001, first_name: 'Nadia' },
    botToken,
    now - 100_000
  );
  const badExp = verifyTelegramInitData(expired, botToken, {
    nowSeconds: now,
    maxAgeSeconds: 86400,
  });
  assert.equal(badExp.valid, false);
});

test('Session token signing and verification respects expiry and tamper resistance', () => {
  const secret = 'test-session-secret-32-bytes-minimum';
  const token = signSessionToken({ sid: 's1', uid: 'u1', exp: 2_000_000 }, secret);
  const parsed = verifySessionToken(token, secret, 1_500_000);
  assert.deepEqual(parsed, { sid: 's1', uid: 'u1', exp: 2_000_000 });

  assert.equal(verifySessionToken(token, secret, 2_500_000), null);
  assert.equal(verifySessionToken(`${token}x`, secret, 1_500_000), null);
});

test('RBAC prevents privilege escalation and isolates DEVELOPER role control', () => {
  assert.equal(hasPermission('SUPPORT', [], 'users.view'), true);
  assert.equal(hasPermission('SUPPORT', [], 'wallet.adjust'), false);
  assert.equal(hasPermission('MODERATOR', [], 'posts.moderate'), true);
  assert.equal(hasPermission('ADMIN', [], 'roles.manage'), false);
  assert.equal(hasPermission('DEVELOPER', [], 'system.configure'), true);

  // ADMIN cannot grant DEVELOPER
  const adminGrantDev = canAssignRole({
    actorId: 'u_admin',
    actorRole: 'ADMIN',
    actorPermissions: ['roles.manage', 'users.manage'],
    targetUserId: 'u_user',
    targetCurrentRole: 'USER',
    newRole: 'DEVELOPER',
  });
  assert.equal(adminGrantDev.allowed, false);

  // ADMIN cannot revoke DEVELOPER
  const adminRevokeDev = canAssignRole({
    actorId: 'u_admin',
    actorRole: 'ADMIN',
    actorPermissions: ['roles.manage'],
    targetUserId: 'u_dev',
    targetCurrentRole: 'DEVELOPER',
    newRole: 'USER',
  });
  assert.equal(adminRevokeDev.allowed, false);

  // DEVELOPER can grant DEVELOPER with confirmation
  const devGrantDev = canAssignRole({
    actorId: 'u_dev',
    actorRole: 'DEVELOPER',
    actorPermissions: [],
    targetUserId: 'u_admin',
    targetCurrentRole: 'ADMIN',
    newRole: 'DEVELOPER',
    developerConfirmationCode: 'CONFIRM-DEV',
    expectedDeveloperConfirmation: 'CONFIRM-DEV',
  });
  assert.equal(devGrantDev.allowed, true);
});

test('Env-based Telegram ID allowlist validates ADMIN and DEVELOPER roles safely', () => {
  const parsed = parseTelegramIdAllowlist(' "123456789, invalid_id; 987654321\n555000111 123abc" ');
  assert.deepEqual(Array.from(parsed), ['123456789', '987654321', '555000111']);

  const env = {
    ADMIN_TELEGRAM_IDS: '111222333, 444555666',
    DEVELOPER_TELEGRAM_IDS: '999888777, 444555666',
  } as unknown as NodeJS.ProcessEnv;

  assert.equal(resolveEnvAssignedRole('111222333', env), 'ADMIN');
  assert.equal(resolveEnvAssignedRole(999888777, env), 'DEVELOPER');
  // DEVELOPER takes precedence if an ID is listed in both
  assert.equal(resolveEnvAssignedRole('444555666', env), 'DEVELOPER');
  assert.equal(resolveEnvAssignedRole('777000111', env), null);
  assert.equal(resolveEnvAssignedRole('not-a-numeric-id', env), null);
  assert.equal(resolveEnvAssignedRole(null, env), null);

  assert.equal(isEnvElevatedAdmin('111222333', env), true);
  assert.equal(isEnvElevatedAdmin('777000111', env), false);
});

test('Username validation normalizes handles, enforces format, and blocks reserved names', () => {
  assert.deepEqual(validateAndNormalizeUsername(' @Alik_Dev01 '), { ok: true, username: 'alik_dev01' });
  assert.equal(validateAndNormalizeUsername('ab').ok, false);
  assert.equal(validateAndNormalizeUsername('bad-handle!').ok, false);
  assert.equal(validateAndNormalizeUsername('anonymous').ok, false);
  assert.equal(validateAndNormalizeUsername('@ADMIN').ok, false);
  assert.equal(validateAndNormalizeUsername('system').ok, false);
});

test('ADMIN role includes wallet.adjust permission and anonymous summary hides all author identity', () => {
  assert.equal(hasPermission('ADMIN', [], 'wallet.adjust'), true);
  const anon = buildAnonymousAuthorSummary();
  assert.equal(anon.id, 'anonymous');
  assert.equal(anon.username, 'anonymous');
  assert.equal(anon.displayName, 'Anonymous');
  assert.equal(anon.avatarUrl, null);
  assert.equal(anon.role, 'USER');
  assert.equal(anon.telegramVerified, false);
  assert.equal(anon.isPremium, false);
});

test('Streak engine enforces idempotency, timezone day boundaries, and milestone rewards', () => {
  const utcDate = new Date('2026-12-12T20:30:00.000Z');
  assert.equal(getLocalDayKey(utcDate, 'UTC'), '2026-12-12');
  assert.equal(getLocalDayKey(utcDate, 'Asia/Jakarta'), '2026-12-13');
  assert.equal(getPreviousDayKey('2026-12-13'), '2026-12-12');

  // Couple streak: partner already checked in today -> second partner triggers day increment + milestone
  const coupleAdvance = evaluatePairCheckIn({
    currentDays: 89,
    longestDays: 89,
    lastCompletedDayKey: '2026-12-12',
    todayDayKey: '2026-12-13',
    userACheckedToday: false,
    userBCheckedToday: true,
    actorIsA: true,
  });
  assert.equal(coupleAdvance.alreadyCheckedIn, false);
  assert.equal(coupleAdvance.streakAdvanced, true);
  assert.equal(coupleAdvance.newCurrentDays, 90);
  assert.equal(coupleAdvance.milestoneUnlocked, 90);
  assert.equal(coupleAdvance.coinsAwarded, 270);

  // Duplicate check-in by same user is idempotent (0 coins, no advance)
  const duplicate = evaluatePairCheckIn({
    currentDays: 90,
    longestDays: 90,
    lastCompletedDayKey: '2026-12-13',
    todayDayKey: '2026-12-13',
    userACheckedToday: true,
    userBCheckedToday: true,
    actorIsA: true,
  });
  assert.equal(duplicate.alreadyCheckedIn, true);
  assert.equal(duplicate.coinsAwarded, 0);

  // Group streak: 3rd member hits minimum threshold of 3
  const groupRes = evaluateGroupCheckIn({
    currentDays: 26,
    lastCompletedDayKey: '2026-12-12',
    todayDayKey: '2026-12-13',
    checkedMembersTodayCount: 2,
    minMembersPerDay: 3,
    actorAlreadyCheckedToday: false,
  });
  assert.equal(groupRes.streakAdvanced, true);
  assert.equal(groupRes.newCurrentDays, 27);
  assert.equal(groupRes.newCheckedCount, 3);
});

test('Economy rules validate gift balances, shortfall reporting, and premium expiry', () => {
  const insufficient = evaluateGiftTransfer({
    senderId: 'u1',
    recipientId: 'u2',
    senderBalance: 120,
    recipientBalance: 500,
    giftPrice: 240,
    giftEnabled: true,
  });
  assert.equal(insufficient.ok, false);
  assert.equal(insufficient.shortfall, 120);

  const okGift = evaluateGiftTransfer({
    senderId: 'u1',
    recipientId: 'u2',
    senderBalance: 12840,
    recipientBalance: 500,
    giftPrice: 120,
    giftEnabled: true,
  });
  assert.equal(okGift.ok, true);
  assert.equal(okGift.newSenderBalance, 12720);
  assert.equal(okGift.newRecipientBalance, 596);

  const expiry = calculatePremiumExpiry(null, 'MONTHLY', new Date('2026-12-01T00:00:00.000Z'));
  assert.equal(expiry, '2026-12-31T00:00:00.000Z');
});

test('Profile media validation checks magic bytes, rejects SVG/XSS URLs, and preserves custom avatars vs Telegram defaults', () => {
  // Valid minimal PNG header + padding
  const pngHeader = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  ]);
  const validPngDataUrl = `data:image/png;base64,${pngHeader.toString('base64')}`;
  const parsed = parseAndValidateImageDataUrl(validPngDataUrl);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.mimeType, 'image/png');
  }

  // Reject spoofed MIME (PNG bytes declared as image/jpeg)
  const spoofed = parseAndValidateImageDataUrl(
    `data:image/jpeg;base64,${pngHeader.toString('base64')}`
  );
  assert.equal(spoofed.ok, false);

  // Reject SVG XSS attempt
  const svgAttempt = parseAndValidateImageDataUrl(
    `data:image/svg+xml;base64,${Buffer.from('<svg onload="alert(1)"/>').toString('base64')}`
  );
  assert.equal(svgAttempt.ok, false);

  // URL allowlist
  assert.equal(isAllowedProfileMediaUrl(null), true);
  assert.equal(isAllowedProfileMediaUrl('/api/v1/media/med_123456abcdef'), true);
  assert.equal(isAllowedProfileMediaUrl('https://t.me/i/userpic/320/nadia.jpg'), true);
  assert.equal(isAllowedProfileMediaUrl('javascript:alert(1)'), false);
  assert.equal(isAllowedProfileMediaUrl('http://127.0.0.1:3000/secret'), false);

  // Telegram login keeps default synced when no custom avatar set
  const synced = resolveTelegramLoginAvatarUpdate({
    existingAvatarUrl: 'https://t.me/i/userpic/320/old.jpg',
    existingTelegramPhotoUrl: 'https://t.me/i/userpic/320/old.jpg',
    incomingTelegramPhotoUrl: 'https://t.me/i/userpic/320/new.jpg',
  });
  assert.equal(synced.nextTelegramPhotoUrl, 'https://t.me/i/userpic/320/new.jpg');
  assert.equal(synced.nextAvatarUrl, 'https://t.me/i/userpic/320/new.jpg');

  // Telegram login preserves custom uploaded avatar while updating telegramPhotoUrl
  const preserved = resolveTelegramLoginAvatarUpdate({
    existingAvatarUrl: '/api/v1/media/med_custom123456',
    existingTelegramPhotoUrl: 'https://t.me/i/userpic/320/old.jpg',
    incomingTelegramPhotoUrl: 'https://t.me/i/userpic/320/new.jpg',
  });
  assert.equal(preserved.nextTelegramPhotoUrl, 'https://t.me/i/userpic/320/new.jpg');
  assert.equal(preserved.nextAvatarUrl, '/api/v1/media/med_custom123456');

  // Video (MP4/WebM) and animated GIF cover validation
  const mp4Buf = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
  const mp4Cover = parseAndValidateMediaBuffer(mp4Buf, 'video/mp4', 'cover');
  assert.equal(mp4Cover.ok, true);
  const mp4Avatar = parseAndValidateMediaBuffer(mp4Buf, 'video/mp4', 'avatar');
  assert.equal(mp4Avatar.ok, false);

  const webmBuf = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81]);
  const webmCover = parseAndValidateMediaBuffer(webmBuf, 'video/webm', 'cover');
  assert.equal(webmCover.ok, true);

  const gifBuf = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00', 'ascii');
  const gifCover = parseAndValidateMediaBuffer(gifBuf, 'image/gif', 'cover');
  assert.equal(gifCover.ok, true);

  // Reject spoofed MP4 bytes declared as image/png
  const spoofedVideo = parseAndValidateMediaBuffer(mp4Buf, 'image/png', 'cover');
  assert.equal(spoofedVideo.ok, false);
});

test('Mini App presence & Telegram bot notification delivery rules handle online/offline and preferences', async () => {
  const now = 1_760_000_000_000;
  assert.equal(isUserOpeningMiniApp({ miniAppActiveUntil: null }, false, now), false);
  assert.equal(isUserOpeningMiniApp({ miniAppActiveUntil: null }, true, now), true);
  assert.equal(
    isUserOpeningMiniApp({ miniAppActiveUntil: new Date(now + 30_000).toISOString() }, false, now),
    true
  );
  assert.equal(
    isUserOpeningMiniApp({ miniAppActiveUntil: new Date(now - 5_000).toISOString() }, false, now),
    false
  );

  // Bot DM opt-out and category preferences
  assert.equal(isBotNotificationAllowed(null, 'SOCIAL'), true);
  assert.equal(isBotNotificationAllowed({ notificationsTelegramBot: false }, 'SYSTEM'), false);
  assert.equal(
    isBotNotificationAllowed({ notificationsTelegramBot: true, notificationsSocial: false }, 'SOCIAL'),
    false
  );
  assert.equal(
    isBotNotificationAllowed({ notificationsTelegramBot: true, notificationsStreaks: false }, 'STREAK'),
    false
  );
  assert.equal(
    isBotNotificationAllowed({ notificationsTelegramBot: true, notificationsGifts: true }, 'GIFTS'),
    true
  );

  // HTML escaping + streak invitation inline Accept/Decline buttons + HTTPS web_app guard
  const prevAppUrl = process.env.APP_URL;
  process.env.APP_URL = 'http://localhost:3000';
  const localPayload = buildTelegramNotificationPayload(
    {
      category: 'STREAK',
      type: 'STREAK_INVITE',
      title: 'Alya <script> invited you',
      body: '1 & 2 > 0',
      invitationId: 'inv_123',
      invitationType: 'COUPLE',
      targetRoute: '/connections',
    },
    '99887766'
  );
  assert.equal(String(localPayload.text).includes('<script>'), false);
  assert.ok(String(localPayload.text).includes('Alya &lt;script&gt; invited you'));
  const localMarkup = localPayload.reply_markup as { inline_keyboard: Array<Array<{ text: string; callback_data?: string }>> };
  assert.equal(localMarkup.inline_keyboard.length, 1);
  assert.equal(localMarkup.inline_keyboard[0][0].callback_data, 'invite:accept:inv_123');
  assert.equal(localMarkup.inline_keyboard[0][1].callback_data, 'invite:decline:inv_123');

  process.env.APP_URL = 'https://npost.app';
  const prodPayload = buildTelegramNotificationPayload(
    {
      category: 'GIFTS',
      type: 'GIFT_RECEIVED',
      title: 'You received a Flame gift',
      body: 'Keep going!',
      invitationId: null,
      invitationType: null,
      targetRoute: '/wallet',
    },
    '99887766'
  );
  const prodMarkup = prodPayload.reply_markup as { inline_keyboard: Array<Array<{ web_app?: { url: string } }>> };
  assert.equal(prodMarkup.inline_keyboard[0][0].web_app?.url, 'https://npost.app/wallet');
  process.env.APP_URL = prevAppUrl;

  // sendTelegramBotMessage delegates cleanly to Telegram Bot API
  let calledUrl = '';
  let calledBody = '';
  const sent = await sendTelegramBotMessage(
    '99887766',
    { text: 'Hello' },
    {
      botToken: '123:test-token',
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        calledUrl = String(url);
        calledBody = String(init?.body ?? '');
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    }
  );
  assert.equal(sent, true);
  assert.equal(calledUrl, 'https://api.telegram.org/bot123:test-token/sendMessage');
  assert.equal(JSON.parse(calledBody).chat_id, '99887766');
});

test('Telegram bot command parser supports @botname mentions, arguments, and defines core commands', () => {
  assert.deepEqual(parseTelegramCommand('/start'), { command: '/start', args: '' });
  assert.deepEqual(parseTelegramCommand('/find@NPostOfficialBot 778899'), {
    command: '/find',
    args: '778899',
  });
  assert.deepEqual(parseTelegramCommand('  /CHECKIN  '), { command: '/checkin', args: '' });
  assert.deepEqual(parseTelegramCommand('hello bot'), { command: '', args: '' });

  const commandNames = BOT_COMMAND_DEFINITIONS.map((c) => c.command);
  for (const required of ['start', 'streak', 'checkin', 'wallet', 'notifications', 'find', 'mute', 'unmute', 'help']) {
    assert.ok(commandNames.includes(required as typeof commandNames[number]));
  }
});

test('computeAdminStreakSync sets lastCompletedDay cleanly and preserves user longest streaks', () => {
  // When markCompletedToday is false, lastCompletedDay becomes yesterday so today's check-in advances +1
  const pendingToday = computeAdminStreakSync({
    requestedCurrentDays: 120,
    existingLongestDays: 80,
    markCompletedToday: false,
    todayDayKey: '2026-12-15',
    userACurrentStreak: 5,
    userALongestStreak: 20,
    userBCurrentStreak: 150,
    userBLongestStreak: 200,
  });
  assert.equal(pendingToday.currentDays, 120);
  assert.equal(pendingToday.longestDays, 120);
  assert.equal(pendingToday.lastCompletedDay, '2026-12-14');
  assert.equal(pendingToday.userANextCurrent, 120);
  assert.equal(pendingToday.userANextLongest, 120);
  assert.equal(pendingToday.userBNextCurrent, 150);
  assert.equal(pendingToday.userBNextLongest, 200);

  // Verify evaluatePairCheckIn after admin set advances 120 -> 121
  const nextCheckin = evaluatePairCheckIn({
    currentDays: pendingToday.currentDays,
    longestDays: pendingToday.longestDays,
    lastCompletedDayKey: pendingToday.lastCompletedDay,
    todayDayKey: '2026-12-15',
    userACheckedToday: false,
    userBCheckedToday: true,
    actorIsA: true,
  });
  assert.equal(nextCheckin.streakAdvanced, true);
  assert.equal(nextCheckin.newCurrentDays, 121);

  // When markCompletedToday is true, lastCompletedDay equals todayDayKey
  const doneToday = computeAdminStreakSync({
    requestedCurrentDays: 45,
    requestedLongestDays: 90,
    markCompletedToday: true,
    todayDayKey: '2026-12-15',
    userACurrentStreak: 0,
    userALongestStreak: 0,
    userBCurrentStreak: 10,
    userBLongestStreak: 10,
  });
  assert.equal(doneToday.longestDays, 90);
  assert.equal(doneToday.lastCompletedDay, '2026-12-15');
});

test('Daily streak reminder time rules validate HH:MM, timezone clocks, and idempotency', () => {
  assert.equal(isValidReminderTime('08:00'), true);
  assert.equal(isValidReminderTime('23:59'), true);
  assert.equal(isValidReminderTime('24:00'), false);
  assert.equal(isValidReminderTime('8:00'), false);

  assert.equal(isValidIanaTimeZone('Asia/Jakarta'), true);
  assert.equal(isValidIanaTimeZone('Invalid/Zone'), false);

  // 2026-12-15T13:05:00Z is 20:05 in Asia/Jakarta (UTC+7)
  const utcNow = new Date('2026-12-15T13:05:00.000Z');
  const jakartaClock = getLocalClockParts(utcNow, 'Asia/Jakarta');
  assert.equal(jakartaClock.dayKey, '2026-12-15');
  assert.equal(jakartaClock.hhmm, '20:05');

  // Reminder configured for 20:00 should trigger at 20:05 when pending > 0
  const due = shouldSendDailyStreakReminder({
    now: utcNow,
    timeZone: 'Asia/Jakarta',
    reminderEnabled: true,
    reminderTime: '20:00',
    lastReminderDayKey: '2026-12-14',
    pendingStreaksCount: 2,
  });
  assert.equal(due.shouldSend, true);

  // Already reminded today -> should not send again
  const alreadySent = shouldSendDailyStreakReminder({
    now: utcNow,
    timeZone: 'Asia/Jakarta',
    reminderEnabled: true,
    reminderTime: '20:00',
    lastReminderDayKey: '2026-12-15',
    pendingStreaksCount: 2,
  });
  assert.equal(alreadySent.shouldSend, false);

  // Configured for 21:00 -> too early at 20:05
  const tooEarly = shouldSendDailyStreakReminder({
    now: utcNow,
    timeZone: 'Asia/Jakarta',
    reminderEnabled: true,
    reminderTime: '21:00',
    lastReminderDayKey: null,
    pendingStreaksCount: 2,
  });
  assert.equal(tooEarly.shouldSend, false);

  // Disabled or 0 pending streaks -> should not send
  assert.equal(
    shouldSendDailyStreakReminder({
      now: utcNow,
      timeZone: 'Asia/Jakarta',
      reminderEnabled: false,
      reminderTime: '20:00',
      pendingStreaksCount: 2,
    }).shouldSend,
    false
  );
  assert.equal(
    shouldSendDailyStreakReminder({
      now: utcNow,
      timeZone: 'Asia/Jakarta',
      reminderEnabled: true,
      reminderTime: '20:00',
      pendingStreaksCount: 0,
    }).shouldSend,
    false
  );
});

test('sendTelegramBotMessage retries without web_app buttons on 400 rejection and ignores placeholder APP_URL', async () => {
  const prevAppUrl = process.env.APP_URL;
  process.env.APP_URL = '"MY_APP_URL"';
  assert.equal(getPublicAppBaseUrl(), null);
  process.env.APP_URL = '"https://npost.vercel.app/"';
  assert.equal(getPublicAppBaseUrl(), 'https://npost.vercel.app');
  process.env.APP_URL = prevAppUrl;

  const attempts: Array<Record<string, unknown>> = [];
  const ok = await sendTelegramBotMessage(
    '555666777',
    {
      text: '<b>Menu</b>',
      parse_mode: 'HTML',
      reply_markup: {
        inline_keyboard: [
          [{ text: 'Open', web_app: { url: 'https://bad-preview.example' } }],
          [{ text: 'Streaks', callback_data: 'cmd:streaks' }],
        ],
      },
    },
    {
      botToken: '123:test',
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        attempts.push(parsed);
        if (attempts.length === 1) {
          return new Response(
            JSON.stringify({ ok: false, description: 'Bad Request: BUTTON_URL_INVALID' }),
            { status: 400 }
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    }
  );

  assert.equal(ok, true);
  assert.equal(attempts.length, 2);
  const retryMarkup = attempts[1].reply_markup as {
    inline_keyboard: Array<Array<{ text: string; callback_data?: string }>>;
  };
  assert.equal(retryMarkup.inline_keyboard.length, 1);
  assert.equal(retryMarkup.inline_keyboard[0][0].callback_data, 'cmd:streaks');
});

test('Streak Freeze shop purchase rules enforce enabled toggle, balance shortfall, and inventory cap', () => {
  const okBuy = evaluateStreakFreezePurchase({
    enabled: true,
    balance: 400,
    ownedCount: 1,
    maxInventory: 5,
    priceCoins: 150,
    quantity: 1,
  });
  assert.equal(okBuy.ok, true);
  assert.equal(okBuy.newBalance, 250);
  assert.equal(okBuy.newOwnedCount, 2);

  const lowCoins = evaluateStreakFreezePurchase({
    enabled: true,
    balance: 50,
    ownedCount: 0,
    maxInventory: 5,
    priceCoins: 150,
  });
  assert.equal(lowCoins.ok, false);
  assert.equal(lowCoins.shortfall, 100);

  const capped = evaluateStreakFreezePurchase({
    enabled: true,
    balance: 1000,
    ownedCount: 5,
    maxInventory: 5,
    priceCoins: 150,
  });
  assert.equal(capped.ok, false);

  const disabled = evaluateStreakFreezePurchase({
    enabled: false,
    balance: 1000,
    ownedCount: 0,
    maxInventory: 5,
    priceCoins: 150,
  });
  assert.equal(disabled.ok, false);
});

test('Streak Freeze protects missed check-in days automatically and supports manual freeze', () => {
  assert.equal(computeDayGap('2026-12-13', '2026-12-15'), 2);

  // Missed 1 day (last completed Dec 13, checking in Dec 15) with 1 freeze -> preserved & advances!
  const protectedPair = evaluatePairCheckIn({
    currentDays: 14,
    longestDays: 20,
    lastCompletedDayKey: '2026-12-13',
    todayDayKey: '2026-12-15',
    userACheckedToday: false,
    userBCheckedToday: true,
    actorIsA: true,
    availableFreezes: 1,
    autoProtect: true,
    dailyCheckinCoins: 25,
    milestoneBonusCoins: 300,
  });
  assert.equal(protectedPair.protectedByFreeze, true);
  assert.equal(protectedPair.freezesUsed, 1);
  assert.equal(protectedPair.newCurrentDays, 15);
  assert.equal(protectedPair.coinsAwarded, 25);

  // Missed 2 days (last completed Dec 12, today Dec 15) with only 1 freeze -> insufficient, resets to 1
  const brokenPair = evaluatePairCheckIn({
    currentDays: 14,
    longestDays: 20,
    lastCompletedDayKey: '2026-12-12',
    todayDayKey: '2026-12-15',
    userACheckedToday: false,
    userBCheckedToday: true,
    actorIsA: true,
    availableFreezes: 1,
    autoProtect: true,
  });
  assert.equal(brokenPair.protectedByFreeze, false);
  assert.equal(brokenPair.freezesUsed, 0);
  assert.equal(brokenPair.newCurrentDays, 1);

  // Manual freeze shields today without breaking streak
  const manual = evaluateManualStreakFreeze({
    currentDays: 10,
    lastCompletedDayKey: '2026-12-14',
    todayDayKey: '2026-12-15',
    availableFreezes: 2,
  });
  assert.equal(manual.ok, true);
  if (manual.ok) {
    assert.equal(manual.freezesUsed, 1);
    assert.equal(manual.nextFrozenUntilDay, '2026-12-15');
  }

  // Subsequent check-in while frozenUntilDay covers today does NOT spend another freeze
  const afterManual = evaluateMissedDayProtection({
    currentDays: 10,
    lastCompletedDayKey: '2026-12-13',
    frozenUntilDay: '2026-12-14',
    todayDayKey: '2026-12-15',
    availableFreezes: 1,
    autoProtect: true,
  });
  assert.equal(afterManual.isConsecutive, true);
  assert.equal(afterManual.freezesUsed, 0);
  assert.equal(afterManual.protectedByFreeze, true);
});

test('Developer platform config resolves overrides, validates bounds, and supports custom gift split', () => {
  const defaults = getDefaultPlatformConfig();
  assert.equal(defaults.starter_coins, 5);
  assert.equal(defaults.streak_freeze_price_coins, 150);

  const resolved = resolvePlatformConfig([
    { key: 'starter_coins', value: '50' },
    { key: 'streak_freeze_enabled', value: 'false' },
    { key: 'bot_username', value: '@MyCustomBot' },
  ]);
  assert.equal(resolved.starter_coins, 50);
  assert.equal(resolved.streak_freeze_enabled, false);
  assert.equal(resolved.bot_username, 'MyCustomBot');

  const invalid = validateConfigUpdates({ starter_coins: -10 });
  assert.equal(invalid.ok, false);

  const invalidTime = validateConfigUpdates({ default_streak_reminder_time: '99:00' });
  assert.equal(invalidTime.ok, false);

  const valid = validateConfigUpdates({
    starter_coins: 25,
    streak_freeze_price_coins: 90,
    allow_public_registration: false,
  });
  assert.equal(valid.ok, true);

  const customGift = evaluateGiftTransfer({
    senderId: 'u1',
    recipientId: 'u2',
    senderBalance: 500,
    recipientBalance: 100,
    giftPrice: 100,
    giftEnabled: true,
    recipientSharePercent: 90,
  });
  assert.equal(customGift.ok, true);
  assert.equal(customGift.newRecipientBalance, 190);
});

test('Partner streak check-in notification copy handles pending partner, completed day, and group progress', () => {
  const waitingPartner = buildPartnerCheckInNotificationContent({
    streakType: 'COUPLE',
    actorDisplayName: 'Alya',
    actorUsername: 'alya',
    newDays: 14,
    streakAdvanced: false,
  });
  assert.ok(waitingPartner.title.includes('Alya checked in for your couple streak'));
  assert.ok(waitingPartner.body.includes('14-day couple streak'));

  const completedDay = buildPartnerCheckInNotificationContent({
    streakType: 'FRIEND',
    actorDisplayName: 'Raka',
    newDays: 15,
    streakAdvanced: true,
    protectedByFreeze: true,
  });
  assert.ok(completedDay.title.includes('Day 15 complete'));
  assert.ok(completedDay.body.includes('Both of you checked in today'));
  assert.ok(completedDay.body.includes('Streak Freeze'));

  const groupProgress = buildPartnerCheckInNotificationContent({
    streakType: 'GROUP',
    actorDisplayName: 'Nadia',
    streakName: 'Morning Builders',
    newDays: 9,
    streakAdvanced: false,
    checkedCountToday: 2,
    minMembersPerDay: 3,
  });
  assert.ok(groupProgress.title.includes('Nadia checked in to Morning Builders'));
  assert.ok(groupProgress.body.includes('(2/3 today)'));

  const groupCompleted = buildPartnerCheckInNotificationContent({
    streakType: 'GROUP',
    actorDisplayName: 'Nadia',
    streakName: 'Morning Builders',
    newDays: 10,
    streakAdvanced: true,
    checkedCountToday: 3,
    minMembersPerDay: 3,
  });
  assert.ok(groupCompleted.title.includes('completed Morning Builders'));
  assert.ok(groupCompleted.body.includes('10-day streak'));

  const partnerPayload = buildTelegramNotificationPayload(
    {
      category: 'STREAK',
      type: 'PARTNER_CHECKIN',
      title: completedDay.title,
      body: completedDay.body,
      invitationId: null,
      invitationType: null,
      targetRoute: '/streak/friend/fs_1',
    },
    '123456'
  );
  assert.ok(String(partnerPayload.text).startsWith('🔥'));
});

test('Followed account new post notifications protect anonymous privacy, exclude blocks/mutes, and format Telegram payloads', () => {
  // CRITICAL: anonymous posts must never notify followers
  assert.deepEqual(
    filterFollowerNotificationRecipients({
      authorId: 'u_author',
      isAnonymous: true,
      followerIds: ['u_f1', 'u_f2'],
    }),
    []
  );

  // Exclude self, duplicates, blockers, and muters
  assert.deepEqual(
    filterFollowerNotificationRecipients({
      authorId: 'u_author',
      isAnonymous: false,
      followerIds: ['u_author', 'u_f1', 'u_f2', 'u_f1', 'u_blocked', 'u_muted'],
      blockedByUserIds: ['u_blocked'],
      mutedByUserIds: ['u_muted'],
    }),
    ['u_f1', 'u_f2']
  );

  const longContent = 'A'.repeat(150);
  const copy = buildFollowedNewPostNotificationContent({
    authorDisplayName: 'Alya',
    authorUsername: 'alya',
    postContent: longContent,
    postId: 'p_abc123',
  });
  assert.equal(copy.title, 'Alya (@alya) shared a new post');
  assert.equal(copy.targetRoute, '/post/p_abc123');
  assert.ok(copy.body.endsWith('...'));
  assert.ok(copy.body.length <= 120);

  const mediaOnlyCopy = buildFollowedNewPostNotificationContent({
    authorDisplayName: 'Alya',
    postContent: '   ',
    postId: 'p_img1',
    hasMedia: true,
  });
  assert.equal(mediaOnlyCopy.body, 'Shared a new media post on NPost.');

  const postPayload = buildTelegramNotificationPayload(
    {
      category: 'SOCIAL',
      type: 'FOLLOWED_NEW_POST',
      title: copy.title,
      body: copy.body,
      invitationId: null,
      invitationType: null,
      targetRoute: copy.targetRoute,
    },
    '123456'
  );
  assert.ok(String(postPayload.text).startsWith('📝'));
});

test('Post card PNG layout helpers wrap text, partition gallery thumbnails, format dates, and sanitize filenames', () => {
  const lines = wrapTextLines(
    'This is a content you create. Lorem ipsum dolor sit amet, consectetur adipiscing elit.',
    22,
    (s) => s.length
  );
  assert.ok(lines.length >= 3);
  assert.ok(lines.every((l) => l.length <= 22));

  // Long unbroken token splits safely without overflowing maxWidth
  const longTokenLines = wrapTextLines('https://npost.app/very/long/unbroken/path/segment', 14, (s) => s.length);
  assert.ok(longTokenLines.length >= 3);
  assert.ok(longTokenLines.every((l) => l.length <= 14));

  // Max lines clipping appends ellipsis
  const clipped = wrapTextLines('Line one word two word three word four word five', 12, (s) => s.length, 2);
  assert.equal(clipped.length, 2);
  assert.ok(clipped[1].endsWith('...'));

  // Media partitioning matches single, pair, and 2-main + 3-side-thumbnails + overflow count
  assert.deepEqual(partitionCardMedia(['/img/1.jpg']), {
    hasHighlightCard: false,
    primaryImages: ['/img/1.jpg'],
    sideThumbnails: [],
    overflowCount: 0,
  });

  assert.deepEqual(
    partitionCardMedia(['/img/1.jpg', '/img/2.jpg', '/img/3.jpg', '/img/4.jpg', '/img/5.jpg', '/img/6.jpg']),
    {
      hasHighlightCard: false,
      primaryImages: ['/img/1.jpg', '/img/2.jpg'],
      sideThumbnails: ['/img/3.jpg', '/img/4.jpg', '/img/5.jpg'],
      overflowCount: 1,
    }
  );

  assert.equal(
    partitionCardMedia(['card://daily-streak', '/img/1.jpg']).hasHighlightCard,
    true
  );

  // Relative & full timestamps
  const now = new Date('2026-12-15T12:00:00.000Z').getTime();
  assert.equal(formatRelativeShortTime('2026-12-15T11:58:00.000Z', now), '2 Min ago');
  assert.equal(formatRelativeShortTime('2026-12-15T09:00:00.000Z', now), '3 Hr ago');
  assert.ok(formatCardExportTimestamp('2026-01-04T13:21:00.000Z').includes('2026'));

  // Filename protects anonymous post identity
  assert.equal(
    buildPostPngFilename({ id: 'p_123', isAnonymous: false, author: { id: 'u1', username: 'jobstevy' } }),
    'npost-jobstevy-p_123.png'
  );
  assert.equal(
    buildPostPngFilename({ id: 'p_999', isAnonymous: true, author: { id: 'anonymous', username: 'secret' } }),
    'npost-anonymous-p_999.png'
  );
});

test('Post image compression rules accept large static photos, guard SVG/GIF limits, and scale proportionally', () => {
  // 8 MB JPEG accepted for browser compression
  assert.deepEqual(validatePostImageInput({ type: 'image/jpeg', size: 8 * 1024 * 1024 }), {
    ok: true,
    mode: 'COMPRESS_STATIC',
  });
  // > 15 MB rejected
  assert.equal(validatePostImageInput({ type: 'image/png', size: 16 * 1024 * 1024 }).ok, false);
  // SVG rejected for XSS safety
  assert.equal(validatePostImageInput({ type: 'image/svg+xml', size: 1024 }).ok, false);
  // Small GIF preserved as passthrough, oversized GIF rejected
  assert.deepEqual(validatePostImageInput({ type: 'image/gif', size: 900_000 }), {
    ok: true,
    mode: 'PASSTHROUGH_GIF',
  });
  assert.equal(validatePostImageInput({ type: 'image/gif', size: 2_000_000 }).ok, false);

  // Proportional scaling never upscales small photos and scales down 4K photos cleanly
  assert.deepEqual(computeScaledDimensions(800, 600, 1440), { width: 800, height: 600 });
  assert.deepEqual(computeScaledDimensions(4000, 2000, 1440), { width: 1440, height: 720 });
  assert.deepEqual(computeScaledDimensions(2000, 4000, 1440), { width: 720, height: 1440 });

  // Progressive passes descend in dimension & quality
  assert.ok(POST_IMAGE_COMPRESSION_PASSES.length >= 3);
  assert.ok(
    POST_IMAGE_COMPRESSION_PASSES[0].maxDimension > POST_IMAGE_COMPRESSION_PASSES[1].maxDimension
  );

  // Total media budget allows 4 compressed images (~800KB each = 3.2MB <= 3.5MB)
  const chunk = 'x'.repeat(800_000);
  assert.equal(canFitPostMediaBudget([chunk, chunk, chunk], chunk), true);
  assert.equal(canFitPostMediaBudget([chunk, chunk, chunk, chunk], chunk), false);

  assert.equal(formatBytesCompact(512_000), '500 KB');
  assert.equal(formatBytesCompact(2_621_440), '2.5 MB');
});

test('Two-tier cache handles TTL, hit/miss accounting, prefix invalidation, and loader deduplication', async () => {
  clearCacheForTests();
  assert.equal(await cacheGet('missing:key'), null);

  await cacheSet('npost:leaderboard:global:v1', [{ id: 'u1' }], 30);
  await cacheSet('npost:leaderboard:weekly:v1', [{ id: 'u2' }], 30);
  await cacheSet('npost:user_summary:u1', { username: 'nadia' }, 30);

  const hit = await cacheGet<Array<{ id: string }>>('npost:leaderboard:global:v1');
  assert.deepEqual(hit, [{ id: 'u1' }]);

  let loaderCalls = 0;
  const loaded1 = await cacheGetOrSet('npost:config:v1', 30, async () => {
    loaderCalls += 1;
    return { starter_coins: 5 };
  });
  const loaded2 = await cacheGetOrSet('npost:config:v1', 30, async () => {
    loaderCalls += 1;
    return { starter_coins: 99 };
  });
  assert.equal(loaderCalls, 1);
  assert.deepEqual(loaded1, { starter_coins: 5 });
  assert.deepEqual(loaded2, { starter_coins: 5 });

  await cacheDelByPrefix('npost:leaderboard:');
  assert.equal(await cacheGet('npost:leaderboard:global:v1'), null);
  assert.equal(await cacheGet('npost:leaderboard:weekly:v1'), null);
  assert.deepEqual(await cacheGet('npost:user_summary:u1'), { username: 'nadia' });

  const stats = getCacheStats();
  assert.equal(stats.backend, 'memory-lru');
  assert.ok(stats.hits >= 2);
  assert.ok(stats.misses >= 4);
  clearCacheForTests();
});

test('Performance metrics calculate p50/p95/p99 percentiles, normalize dynamic routes, and track Web Vitals', () => {
  resetPerformanceMetricsForTests();
  const sample = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(computePercentile(sample, 50), 50);
  assert.equal(computePercentile(sample, 95), 95);
  assert.equal(computePercentile(sample, 99), 99);

  const summary = summarizeLatencySamples([10, 20, 30, 40, 200]);
  assert.equal(summary.count, 5);
  assert.equal(summary.p50Ms, 30);
  assert.equal(summary.maxMs, 200);

  assert.equal(normalizeMetricsRoute('GET', '/api/v1/posts/p_abc123?feed=for_you'), 'GET /api/v1/posts/:id');
  assert.equal(normalizeMetricsRoute('GET', '/api/v1/profiles/nadiaanindya'), 'GET /api/v1/profiles/:username');
  assert.equal(normalizeMetricsRoute('GET', '/api/v1/media/med_123456abcd'), 'GET /api/v1/media/:mediaId');

  recordApiLatency('GET', '/api/v1/posts', 14.5, 200);
  recordApiLatency('GET', '/api/v1/posts', 22.0, 200);
  recordApiLatency('POST', '/api/v1/posts', 48.0, 500);
  recordDbLatency(4.2);
  recordDbLatency(125.0);
  recordClientVitals({ route: '/home', lcpMs: 820, inpMs: 32, cls: 0.01, ttfbMs: 42 });

  const snap = getPerformanceSnapshot();
  assert.equal(snap.api.totalRequests, 3);
  assert.equal(snap.api.totalErrors, 1);
  assert.equal(snap.database.totalQueries, 2);
  assert.equal(snap.database.slowQueries, 1);
  assert.equal(snap.webVitals.sampleCount, 1);
  assert.equal(snap.webVitals.lcp.p50Ms, 820);
  assert.equal(snap.webVitals.avgCls, 0.01);
  resetPerformanceMetricsForTests();
});

test('Pre-midnight reminder stages, countdown formatting, and 1-tap Telegram check-in buttons work accurately', () => {
  // 20:05 Asia/Jakarta (13:05 UTC) -> 3h 55m remaining, Stage 1 DAILY
  const eveningUtc = new Date('2026-12-15T13:05:00.000Z');
  const remEvening = computeTimeRemainingBeforeMidnight(eveningUtc, 'Asia/Jakarta');
  assert.equal(remEvening.minutesRemaining, 235);
  assert.equal(remEvening.labelEn, '3h 55m');
  assert.equal(remEvening.labelId, '3 jam 55 menit');

  const stageDaily = evaluateStreakReminderStages({
    now: eveningUtc,
    timeZone: 'Asia/Jakarta',
    reminderEnabled: true,
    reminderTime: '20:00',
    lastReminderDayKey: null,
    lastMidnightWarningDayKey: null,
    pendingStreaksCount: 2,
  });
  assert.equal(stageDaily.stage, 'DAILY');

  // 23:25 Asia/Jakarta (16:25 UTC) -> 35m remaining, Stage 2 MIDNIGHT_URGENT fires even after DAILY ran at 20:05
  const preMidnightUtc = new Date('2026-12-15T16:25:00.000Z');
  const stageUrgent = evaluateStreakReminderStages({
    now: preMidnightUtc,
    timeZone: 'Asia/Jakarta',
    reminderEnabled: true,
    reminderTime: '20:00',
    lastReminderDayKey: '2026-12-15',
    lastMidnightWarningDayKey: null,
    pendingStreaksCount: 1,
  });
  assert.equal(stageUrgent.stage, 'MIDNIGHT_URGENT');
  assert.equal(stageUrgent.timeRemainingLabelEn, '35 minutes');

  // Once MIDNIGHT_URGENT has fired today, do not duplicate
  const stageUrgentDone = evaluateStreakReminderStages({
    now: preMidnightUtc,
    timeZone: 'Asia/Jakarta',
    reminderEnabled: true,
    reminderTime: '20:00',
    lastReminderDayKey: '2026-12-15',
    lastMidnightWarningDayKey: '2026-12-15',
    pendingStreaksCount: 1,
  });
  assert.equal(stageUrgentDone.stage, 'NONE');

  // If user configured a late reminder >= 22:45 and DAILY already fired today, suppress redundant Stage 2 ping
  const stageLateAvoidDup = evaluateStreakReminderStages({
    now: preMidnightUtc,
    timeZone: 'Asia/Jakarta',
    reminderEnabled: true,
    reminderTime: '22:50',
    lastReminderDayKey: '2026-12-15',
    lastMidnightWarningDayKey: null,
    pendingStreaksCount: 1,
  });
  assert.equal(stageLateAvoidDup.stage, 'NONE');

  // Copy formatting includes streak names & countdown
  const copy = buildStreakReminderNotificationContent({
    stage: 'MIDNIGHT_URGENT',
    language: 'id',
    pendingCount: 3,
    timeRemainingLabel: stageUrgent.timeRemainingLabelId,
    streakLabels: ['Alya', 'Morning Builders', 'Raka'],
  });
  assert.equal(copy.type, 'STREAK_MIDNIGHT_URGENT');
  assert.ok(copy.title.includes('35 menit lagi'));
  assert.ok(copy.body.includes('Alya, Morning Builders +1'));

  // Telegram payload attaches ⏰ icon and 1-tap Check-In Now button
  const prevAppUrl = process.env.APP_URL;
  process.env.APP_URL = 'http://localhost:3000';
  const dmPayload = buildTelegramNotificationPayload(
    {
      category: 'STREAK',
      type: copy.type,
      title: copy.title,
      body: copy.body,
      invitationId: null,
      invitationType: null,
      targetRoute: '/streak',
    },
    '99887766'
  );
  assert.ok(String(dmPayload.text).startsWith('⏰'));
  const markup = dmPayload.reply_markup as {
    inline_keyboard: Array<Array<{ text: string; callback_data?: string }>>;
  };
  assert.equal(markup.inline_keyboard[0][0].callback_data, 'cmd:checkin');
  process.env.APP_URL = prevAppUrl;
});







