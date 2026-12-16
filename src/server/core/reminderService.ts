import { getCollections, isDuplicateKeyError } from '../db/database';
import {
  buildStreakReminderNotificationContent,
  dispatchNotification,
} from './notifications';
import { evaluateStreakReminderStages, getLocalDayKey } from './streakRules';

export interface DailyReminderRunResult {
  checkedUsers: number;
  sentCount: number;
  dailySentCount: number;
  midnightUrgentSentCount: number;
}

/**
 * Evaluates active users' configured daily streak reminder time AND final-hour
 * pre-midnight urgent reminders, then dispatches push notifications (in-app,
 * WebSocket/browser push, and Telegram Bot DM when offline) for any active
 * streaks still awaiting today's check-in.
 */
export async function processDueDailyStreakReminders(
  options: { now?: Date } = {}
): Promise<DailyReminderRunResult> {
  const now = options.now ?? new Date();
  const db = await getCollections();

  const users = await db.users
    .find(
      { status: 'ACTIVE' },
      { projection: { _id: 1, displayName: 1, username: 1, timezone: 1 } }
    )
    .toArray();
  if (users.length === 0) {
    return { checkedUsers: 0, sentCount: 0, dailySentCount: 0, midnightUrgentSentCount: 0 };
  }

  const userIds = users.map((u) => u._id);
  const userNameMap = new Map(
    users.map((u) => [u._id, u.displayName || (u.username ? `@${u.username}` : 'Partner')])
  );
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
      db.friend_streaks
        .find({ status: 'ACTIVE' }, { projection: { _id: 1, userAId: 1, userBId: 1 } })
        .toArray(),
      db.couple_streaks
        .find({ status: 'ACTIVE' }, { projection: { _id: 1, userAId: 1, userBId: 1 } })
        .toArray(),
      db.group_members
        .find({ userId: { $in: userIds } }, { projection: { _id: 1, groupId: 1, userId: 1 } })
        .toArray(),
      db.group_streaks
        .find({ status: 'ACTIVE' }, { projection: { _id: 1, name: 1 } })
        .toArray(),
      db.streak_checkins
        .find(
          {
            userId: { $in: userIds },
            dayKey: { $in: Array.from(distinctDayKeys) },
          },
          { projection: { _id: 1, userId: 1, dayKey: 1, streakType: 1, streakId: 1 } }
        )
        .toArray(),
    ]);

  const settingsMap = new Map(settingsRows.map((s) => [s._id, s]));
  const activeGroupNameMap = new Map(activeGroups.map((g) => [g._id, g.name]));

  const checkedSet = new Set(
    checkins.map((c) => `${c.userId}:${c.dayKey}:${c.streakType}:${c.streakId}`)
  );

  // Build per-user active streak list with readable labels
  const userStreaks = new Map<
    string,
    Array<{ type: 'FRIEND' | 'COUPLE' | 'GROUP'; id: string; label: string }>
  >();
  const pushStreak = (
    uid: string,
    type: 'FRIEND' | 'COUPLE' | 'GROUP',
    id: string,
    label: string
  ) => {
    const arr = userStreaks.get(uid);
    if (arr) {
      arr.push({ type, id, label });
    } else {
      userStreaks.set(uid, [{ type, id, label }]);
    }
  };

  for (const f of friendRows) {
    const nameB = userNameMap.get(f.userBId) || 'Friend';
    const nameA = userNameMap.get(f.userAId) || 'Friend';
    pushStreak(f.userAId, 'FRIEND', f._id, nameB);
    pushStreak(f.userBId, 'FRIEND', f._id, nameA);
  }
  for (const c of coupleRows) {
    const nameB = userNameMap.get(c.userBId) || 'Partner';
    const nameA = userNameMap.get(c.userAId) || 'Partner';
    pushStreak(c.userAId, 'COUPLE', c._id, `Couple · ${nameB}`);
    pushStreak(c.userBId, 'COUPLE', c._id, `Couple · ${nameA}`);
  }
  for (const m of groupMemberRows) {
    const groupName = activeGroupNameMap.get(m.groupId);
    if (groupName) {
      pushStreak(m.userId, 'GROUP', m.groupId, groupName);
    }
  }

  let sentCount = 0;
  let dailySentCount = 0;
  let midnightUrgentSentCount = 0;

  for (const user of users) {
    const dayKey = userDayKeys.get(user._id)!;
    const activeForUser = userStreaks.get(user._id) || [];
    const pendingStreaks = activeForUser.filter(
      (s) => !checkedSet.has(`${user._id}:${dayKey}:${s.type}:${s.id}`)
    );
    const pendingCount = pendingStreaks.length;

    const settings = settingsMap.get(user._id);
    const evaluation = evaluateStreakReminderStages({
      now,
      timeZone: user.timezone || 'UTC',
      reminderEnabled: settings?.streakReminderEnabled ?? true,
      reminderTime: settings?.streakReminderTime || '20:00',
      notificationsStreaks: settings?.notificationsStreaks ?? true,
      lastReminderDayKey: settings?.lastStreakReminderDayKey ?? null,
      lastMidnightWarningDayKey: settings?.lastMidnightWarningDayKey ?? null,
      pendingStreaksCount: pendingCount,
    });

    if (evaluation.stage === 'NONE') continue;

    const claimField =
      evaluation.stage === 'MIDNIGHT_URGENT'
        ? 'lastMidnightWarningDayKey'
        : 'lastStreakReminderDayKey';

    // Atomically claim today's reminder slot so concurrent runners never double-send
    if (settings) {
      const claimed = await db.user_settings.updateOne(
        { _id: user._id, [claimField]: { $ne: evaluation.dayKey } },
        { $set: { [claimField]: evaluation.dayKey } }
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
          lastStreakReminderDayKey:
            evaluation.stage === 'DAILY' ? evaluation.dayKey : null,
          lastMidnightWarningDayKey:
            evaluation.stage === 'MIDNIGHT_URGENT' ? evaluation.dayKey : null,
          theme: 'OBSIDIAN_VIOLET',
          language: 'en',
        });
      } catch (err) {
        if (isDuplicateKeyError(err)) continue;
        throw err;
      }
    }

    const language = (settings?.language || 'en') as 'en' | 'id';
    const content = buildStreakReminderNotificationContent({
      stage: evaluation.stage,
      language,
      pendingCount,
      timeRemainingLabel:
        language === 'id'
          ? evaluation.timeRemainingLabelId
          : evaluation.timeRemainingLabelEn,
      streakLabels: pendingStreaks.map((s) => s.label),
    });

    await dispatchNotification({
      userId: user._id,
      category: 'STREAK',
      type: content.type,
      title: content.title,
      body: content.body,
      targetRoute: '/streak',
      createdAt: now.toISOString(),
    });
    sentCount += 1;
    if (evaluation.stage === 'MIDNIGHT_URGENT') {
      midnightUrgentSentCount += 1;
    } else {
      dailySentCount += 1;
    }
  }

  return {
    checkedUsers: users.length,
    sentCount,
    dailySentCount,
    midnightUrgentSentCount,
  };
}

