import { getCollections, isDuplicateKeyError } from '../db/database';
import { dispatchNotification } from './notifications';
import { getLocalDayKey, shouldSendDailyStreakReminder } from './streakRules';

export interface DailyReminderRunResult {
  checkedUsers: number;
  sentCount: number;
}

/**
 * Evaluates active users' configured daily streak reminder time and dispatches
 * push notifications (in-app + Telegram Bot DM when offline) for any active
 * streaks still awaiting today's check-in.
 */
export async function processDueDailyStreakReminders(
  options: { now?: Date } = {}
): Promise<DailyReminderRunResult> {
  const now = options.now ?? new Date();
  const db = await getCollections();

  const users = await db.users.find({ status: 'ACTIVE' }).toArray();
  if (users.length === 0) {
    return { checkedUsers: 0, sentCount: 0 };
  }

  const userIds = users.map((u) => u._id);
  const userDayKeys = new Map<string, string>();
  const distinctDayKeys = new Set<string>();
  for (const u of users) {
    const dayKey = getLocalDayKey(now, u.timezone || 'UTC');
    userDayKeys.set(u._id, dayKey);
    distinctDayKeys.add(dayKey);
  }

  const [settingsRows, friendRows, coupleRows, groupMemberRows, activeGroups, checkins] =
    await Promise.all([
      db.user_settings.find({ _id: { $in: userIds } }).toArray(),
      db.friend_streaks.find({ status: 'ACTIVE' }).toArray(),
      db.couple_streaks.find({ status: 'ACTIVE' }).toArray(),
      db.group_members.find({ userId: { $in: userIds } }).toArray(),
      db.group_streaks.find({ status: 'ACTIVE' }).toArray(),
      db.streak_checkins
        .find({
          userId: { $in: userIds },
          dayKey: { $in: Array.from(distinctDayKeys) },
        })
        .toArray(),
    ]);

  const settingsMap = new Map(settingsRows.map((s) => [s._id, s]));
  const activeGroupIds = new Set(activeGroups.map((g) => g._id));

  const checkedSet = new Set(
    checkins.map((c) => `${c.userId}:${c.dayKey}:${c.streakType}:${c.streakId}`)
  );

  // Build per-user active streak list
  const userStreaks = new Map<string, Array<{ type: 'FRIEND' | 'COUPLE' | 'GROUP'; id: string }>>();
  const pushStreak = (uid: string, type: 'FRIEND' | 'COUPLE' | 'GROUP', id: string) => {
    const arr = userStreaks.get(uid);
    if (arr) {
      arr.push({ type, id });
    } else {
      userStreaks.set(uid, [{ type, id }]);
    }
  };

  for (const f of friendRows) {
    pushStreak(f.userAId, 'FRIEND', f._id);
    pushStreak(f.userBId, 'FRIEND', f._id);
  }
  for (const c of coupleRows) {
    pushStreak(c.userAId, 'COUPLE', c._id);
    pushStreak(c.userBId, 'COUPLE', c._id);
  }
  for (const m of groupMemberRows) {
    if (activeGroupIds.has(m.groupId)) {
      pushStreak(m.userId, 'GROUP', m.groupId);
    }
  }

  let sentCount = 0;

  for (const user of users) {
    const dayKey = userDayKeys.get(user._id)!;
    const activeForUser = userStreaks.get(user._id) || [];
    const pendingCount = activeForUser.filter(
      (s) => !checkedSet.has(`${user._id}:${dayKey}:${s.type}:${s.id}`)
    ).length;

    const settings = settingsMap.get(user._id);
    const evaluation = shouldSendDailyStreakReminder({
      now,
      timeZone: user.timezone || 'UTC',
      reminderEnabled: settings?.streakReminderEnabled ?? true,
      reminderTime: settings?.streakReminderTime || '20:00',
      notificationsStreaks: settings?.notificationsStreaks ?? true,
      lastReminderDayKey: settings?.lastStreakReminderDayKey ?? null,
      pendingStreaksCount: pendingCount,
    });

    if (!evaluation.shouldSend) continue;

    // Atomically claim today's reminder slot so concurrent runners never double-send
    if (settings) {
      const claimed = await db.user_settings.updateOne(
        { _id: user._id, lastStreakReminderDayKey: { $ne: evaluation.dayKey } },
        { $set: { lastStreakReminderDayKey: evaluation.dayKey } }
      );
      if (claimed.modifiedCount === 0) continue;
    } else {
      try {
        await db.user_settings.insertOne({
          _id: user._id,
          userId: user._id,
          privacyProfileVisibility: 'PUBLIC',
          showStreakOnProfile: true,
          allowStreakInvites: true,
          notificationsSocial: true,
          notificationsStreaks: true,
          notificationsGifts: true,
          notificationsTelegramBot: true,
          streakReminderEnabled: true,
          streakReminderTime: '20:00',
          lastStreakReminderDayKey: evaluation.dayKey,
          theme: 'OBSIDIAN_VIOLET',
          language: 'en',
        });
      } catch (err) {
        if (isDuplicateKeyError(err)) continue;
        throw err;
      }
    }

    const isId = (settings?.language || 'en') === 'id';
    const title = isId
      ? 'Pengingat Streak Harian 🔥'
      : 'Daily Streak Reminder 🔥';
    const body = isId
      ? `Kamu masih punya ${pendingCount} streak aktif yang belum check-in hari ini. Tap untuk check-in atau ketik /checkin!`
      : `You have ${pendingCount} active ${pendingCount === 1 ? 'streak' : 'streaks'} waiting for today's check-in. Open Streaks or send /checkin!`;

    await dispatchNotification({
      userId: user._id,
      category: 'STREAK',
      type: 'STREAK_DAILY_REMINDER',
      title,
      body,
      targetRoute: '/streak',
      createdAt: now.toISOString(),
    });
    sentCount += 1;
  }

  return { checkedUsers: users.length, sentCount };
}
