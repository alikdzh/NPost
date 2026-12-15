import crypto from 'node:crypto';
import { getCollections, isDuplicateKeyError } from '../db/database';
import {
  evaluateGroupCheckIn,
  evaluatePairCheckIn,
  getLocalDayKey,
  getNextMilestone,
} from './streakRules';
import { realtimeHub } from '../ws';

export interface CheckInOutcome {
  alreadyCheckedIn: boolean;
  streakAdvanced: boolean;
  newDays: number;
  nextMilestone?: number;
  coinsAwarded: number;
  milestoneUnlocked: number | null;
}

export async function performStreakCheckIn(params: {
  userId: string;
  type: 'FRIEND' | 'COUPLE' | 'GROUP';
  streakId: string;
  timezone: string;
}): Promise<CheckInOutcome> {
  const { userId, type, streakId, timezone } = params;
  const dayKey = getLocalDayKey(new Date(), timezone || 'UTC');
  const nowIso = new Date().toISOString();
  const db = await getCollections();

  if (type === 'FRIEND' || type === 'COUPLE') {
    const pairCol = type === 'FRIEND' ? db.friend_streaks : db.couple_streaks;
    const row = await pairCol.findOne({ _id: streakId });
    if (!row || (row.userAId !== userId && row.userBId !== userId)) {
      throw Object.assign(new Error('Streak not found.'), { status: 404 });
    }

    const actorIsA = row.userAId === userId;
    const [checkedA, checkedB] = await Promise.all([
      db.streak_checkins.findOne({ _id: `${type}__${streakId}__${row.userAId}__${dayKey}` }),
      db.streak_checkins.findOne({ _id: `${type}__${streakId}__${row.userBId}__${dayKey}` }),
    ]);

    const evalRes = evaluatePairCheckIn({
      currentDays: row.currentDays,
      longestDays: row.longestDays,
      lastCompletedDayKey: row.lastCompletedDay,
      todayDayKey: dayKey,
      userACheckedToday: Boolean(checkedA),
      userBCheckedToday: Boolean(checkedB),
      actorIsA,
    });

    if (evalRes.alreadyCheckedIn) {
      return {
        alreadyCheckedIn: true,
        streakAdvanced: false,
        newDays: row.currentDays,
        coinsAwarded: 0,
        milestoneUnlocked: null,
      };
    }

    try {
      await db.streak_checkins.insertOne({
        _id: `${type}__${streakId}__${userId}__${dayKey}`,
        streakType: type,
        streakId,
        userId,
        dayKey,
        createdAt: nowIso,
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        return {
          alreadyCheckedIn: true,
          streakAdvanced: false,
          newDays: row.currentDays,
          coinsAwarded: 0,
          milestoneUnlocked: null,
        };
      }
      throw err;
    }

    await pairCol.updateOne(
      { _id: streakId },
      {
        $set: {
          currentDays: evalRes.newCurrentDays,
          longestDays: evalRes.newLongestDays,
          lastCompletedDay: evalRes.newLastCompletedDayKey,
        },
      }
    );

    if (evalRes.streakAdvanced) {
      for (const uid of [row.userAId, row.userBId]) {
        const u = await db.users.findOne({ _id: uid });
        if (u) {
          const nextCur = u.currentStreakDays + 1;
          await db.users.updateOne(
            { _id: uid },
            {
              $inc: { currentStreakDays: 1, totalStreakDays: 1 },
              $max: { longestStreakDays: nextCur },
            }
          );
        }
      }
    }

    if (evalRes.coinsAwarded > 0) {
      await db.wallets.updateOne(
        { _id: userId },
        {
          $inc: { balance: evalRes.coinsAwarded, totalEarned: evalRes.coinsAwarded },
          $set: { updatedAt: nowIso },
        }
      );

      await db.wallet_transactions.insertOne({
        _id: `wtx_${crypto.randomUUID().slice(0, 10)}`,
        userId,
        type: 'DAILY_CHECKIN',
        amount: 20,
        title: 'Daily check-in reward',
        subtitle: 'Today',
        createdAt: nowIso,
      });

      if (evalRes.milestoneUnlocked) {
        await db.wallet_transactions.insertOne({
          _id: `wtx_${crypto.randomUUID().slice(0, 10)}`,
          userId,
          type: 'MILESTONE_REWARD',
          amount: 250,
          title: `${evalRes.milestoneUnlocked}-day milestone`,
          subtitle: 'Today',
          createdAt: nowIso,
        });
      }
    }

    const outcome: CheckInOutcome = {
      alreadyCheckedIn: false,
      streakAdvanced: evalRes.streakAdvanced,
      newDays: evalRes.newCurrentDays,
      nextMilestone: getNextMilestone(evalRes.newCurrentDays).target,
      coinsAwarded: evalRes.coinsAwarded,
      milestoneUnlocked: evalRes.milestoneUnlocked,
    };
    realtimeHub.broadcast({ type: 'STREAK_UPDATED', payload: { type, streakId, ...outcome } });
    return outcome;
  }

  // GROUP check-in
  const group = await db.group_streaks.findOne({ _id: streakId });
  if (!group) {
    throw Object.assign(new Error('Streak not found.'), { status: 404 });
  }

  const isMember = await db.group_members.findOne({ _id: `${streakId}__${userId}` });
  if (!isMember) {
    throw Object.assign(new Error('You are not a member of this group.'), { status: 403 });
  }

  const [alreadyDoc, checkedCount] = await Promise.all([
    db.streak_checkins.findOne({ _id: `GROUP__${streakId}__${userId}__${dayKey}` }),
    db.streak_checkins.countDocuments({ streakType: 'GROUP', streakId, dayKey }),
  ]);

  const evalGroup = evaluateGroupCheckIn({
    currentDays: group.currentDays,
    lastCompletedDayKey: group.lastCompletedDay,
    todayDayKey: dayKey,
    checkedMembersTodayCount: checkedCount,
    minMembersPerDay: group.minMembersPerDay,
    actorAlreadyCheckedToday: Boolean(alreadyDoc),
  });

  if (evalGroup.alreadyCheckedIn) {
    return {
      alreadyCheckedIn: true,
      streakAdvanced: false,
      newDays: group.currentDays,
      coinsAwarded: 0,
      milestoneUnlocked: null,
    };
  }

  try {
    await db.streak_checkins.insertOne({
      _id: `GROUP__${streakId}__${userId}__${dayKey}`,
      streakType: 'GROUP',
      streakId,
      userId,
      dayKey,
      createdAt: nowIso,
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      return {
        alreadyCheckedIn: true,
        streakAdvanced: false,
        newDays: group.currentDays,
        coinsAwarded: 0,
        milestoneUnlocked: null,
      };
    }
    throw err;
  }

  await db.group_streaks.updateOne(
    { _id: streakId },
    {
      $set: {
        currentDays: evalGroup.newCurrentDays,
        lastCompletedDay: evalGroup.newLastCompletedDayKey,
      },
      $max: { longestDays: evalGroup.newCurrentDays },
    }
  );

  await db.wallets.updateOne(
    { _id: userId },
    { $inc: { balance: 20, totalEarned: 20 }, $set: { updatedAt: nowIso } }
  );
  await db.wallet_transactions.insertOne({
    _id: `wtx_${crypto.randomUUID().slice(0, 10)}`,
    userId,
    type: 'DAILY_CHECKIN',
    amount: 20,
    title: `Group check-in · ${group.name}`,
    subtitle: 'Today',
    createdAt: nowIso,
  });

  const outcome: CheckInOutcome = {
    alreadyCheckedIn: false,
    streakAdvanced: evalGroup.streakAdvanced,
    newDays: evalGroup.newCurrentDays,
    coinsAwarded: 20,
    milestoneUnlocked: null,
  };
  realtimeHub.broadcast({ type: 'STREAK_UPDATED', payload: { type, streakId, ...outcome } });
  return outcome;
}

export async function performBulkDailyCheckIn(params: {
  userId: string;
  timezone: string;
}): Promise<{
  totalActiveStreaks: number;
  checkedNow: number;
  alreadyDone: number;
  totalCoinsAwarded: number;
  advancedCount: number;
}> {
  const db = await getCollections();
  const { userId, timezone } = params;

  const [friendRows, coupleRows, memberRows] = await Promise.all([
    db.friend_streaks
      .find({ $or: [{ userAId: userId }, { userBId: userId }], status: 'ACTIVE' })
      .toArray(),
    db.couple_streaks
      .find({ $or: [{ userAId: userId }, { userBId: userId }], status: 'ACTIVE' })
      .toArray(),
    db.group_members.find({ userId }).toArray(),
  ]);

  const targets: Array<{ type: 'FRIEND' | 'COUPLE' | 'GROUP'; streakId: string }> = [
    ...friendRows.map((f) => ({ type: 'FRIEND' as const, streakId: f._id })),
    ...coupleRows.map((c) => ({ type: 'COUPLE' as const, streakId: c._id })),
    ...memberRows.map((m) => ({ type: 'GROUP' as const, streakId: m.groupId })),
  ];

  let checkedNow = 0;
  let alreadyDone = 0;
  let totalCoinsAwarded = 0;
  let advancedCount = 0;

  for (const t of targets) {
    try {
      const res = await performStreakCheckIn({
        userId,
        type: t.type,
        streakId: t.streakId,
        timezone,
      });
      if (res.alreadyCheckedIn) {
        alreadyDone += 1;
      } else {
        checkedNow += 1;
        totalCoinsAwarded += res.coinsAwarded;
        if (res.streakAdvanced) advancedCount += 1;
      }
    } catch {
      // Skip inactive/deleted streaks
    }
  }

  return {
    totalActiveStreaks: targets.length,
    checkedNow,
    alreadyDone,
    totalCoinsAwarded,
    advancedCount,
  };
}

export async function respondToStreakInvitation(params: {
  invitationId: string;
  recipientUserId: string;
  action: 'ACCEPT' | 'DECLINE';
}): Promise<{ ok: true; status: 'ACCEPTED' | 'DECLINED'; invitationType: 'FRIEND' | 'COUPLE' | 'GROUP' }> {
  const { invitationId, recipientUserId, action } = params;
  const nextStatus = action === 'ACCEPT' ? 'ACCEPTED' : 'DECLINED';
  const db = await getCollections();

  const inv = await db.streak_invitations.findOne({
    _id: invitationId,
    recipientId: recipientUserId,
    status: 'PENDING',
  });
  if (!inv) {
    throw Object.assign(new Error('Invitation not found or already handled.'), { status: 404 });
  }

  await db.streak_invitations.updateOne({ _id: invitationId }, { $set: { status: nextStatus } });

  const nowIso = new Date().toISOString();
  if (nextStatus === 'ACCEPTED') {
    if (inv.invitationType === 'FRIEND') {
      const existingPair = await db.friend_streaks.findOne({
        $or: [
          { userAId: inv.senderId, userBId: inv.recipientId },
          { userAId: inv.recipientId, userBId: inv.senderId },
        ],
      });
      if (!existingPair) {
        await db.friend_streaks.insertOne({
          _id: `fs_${crypto.randomUUID().slice(0, 8)}`,
          userAId: inv.senderId,
          userBId: inv.recipientId,
          currentDays: 1,
          longestDays: 1,
          lastCompletedDay: null,
          status: 'ACTIVE',
          createdAt: nowIso,
        });
      }
    } else if (inv.invitationType === 'COUPLE') {
      const existingPair = await db.couple_streaks.findOne({
        $or: [
          { userAId: inv.senderId, userBId: inv.recipientId },
          { userAId: inv.recipientId, userBId: inv.senderId },
        ],
      });
      if (!existingPair) {
        await db.couple_streaks.insertOne({
          _id: `cs_${crypto.randomUUID().slice(0, 8)}`,
          userAId: inv.senderId,
          userBId: inv.recipientId,
          currentDays: 1,
          longestDays: 1,
          lastCompletedDay: null,
          status: 'ACTIVE',
          createdAt: nowIso,
        });
      }
    } else if (inv.invitationType === 'GROUP' && inv.groupId) {
      await db.group_members.updateOne(
        { _id: `${inv.groupId}__${recipientUserId}` },
        {
          $setOnInsert: {
            _id: `${inv.groupId}__${recipientUserId}`,
            groupId: inv.groupId,
            userId: recipientUserId,
            role: 'MEMBER',
            joinedAt: nowIso,
          },
        },
        { upsert: true }
      );
    }
  }

  await db.notifications.updateMany(
    { invitationId, userId: recipientUserId },
    { $set: { isRead: true } }
  );

  return { ok: true, status: nextStatus, invitationType: inv.invitationType };
}
