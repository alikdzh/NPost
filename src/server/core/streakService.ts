import crypto from 'node:crypto';
import { getCollections, isDuplicateKeyError } from '../db/database';
import {
  evaluateGroupCheckIn,
  evaluateManualStreakFreeze,
  evaluatePairCheckIn,
  getLocalDayKey,
  getNextMilestone,
} from './streakRules';
import { getPlatformConfig } from './platformConfig';
import { cacheDelByPrefix } from './cache';
import {
  buildPartnerCheckInNotificationContent,
  dispatchNotification,
  dispatchNotificationsBatch,
} from './notifications';
import { realtimeHub } from '../ws';

export interface CheckInOutcome {
  alreadyCheckedIn: boolean;
  streakAdvanced: boolean;
  newDays: number;
  nextMilestone?: number;
  coinsAwarded: number;
  milestoneUnlocked: number | null;
  freezesUsed?: number;
  protectedByFreeze?: boolean;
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
  const [db, config] = await Promise.all([getCollections(), getPlatformConfig()]);

  if (type === 'FRIEND' || type === 'COUPLE') {
    const pairCol = type === 'FRIEND' ? db.friend_streaks : db.couple_streaks;
    const row = await pairCol.findOne({ _id: streakId });
    if (!row || (row.userAId !== userId && row.userBId !== userId)) {
      throw Object.assign(new Error('Streak not found.'), { status: 404 });
    }

    const actorIsA = row.userAId === userId;
    const partnerId = actorIsA ? row.userBId : row.userAId;
    const [checkedA, checkedB, actorUser, partnerUser] = await Promise.all([
      db.streak_checkins.findOne({ _id: `${type}__${streakId}__${row.userAId}__${dayKey}` }),
      db.streak_checkins.findOne({ _id: `${type}__${streakId}__${row.userBId}__${dayKey}` }),
      db.users.findOne({ _id: userId }),
      db.users.findOne({ _id: partnerId }),
    ]);

    const actorFreezes = actorUser?.streakFreezeCount ?? 0;
    const partnerFreezes = partnerUser?.streakFreezeCount ?? 0;

    const evalRes = evaluatePairCheckIn({
      currentDays: row.currentDays,
      longestDays: row.longestDays,
      lastCompletedDayKey: row.lastCompletedDay,
      frozenUntilDay: row.frozenUntilDay ?? null,
      todayDayKey: dayKey,
      userACheckedToday: Boolean(checkedA),
      userBCheckedToday: Boolean(checkedB),
      actorIsA,
      availableFreezes: actorFreezes + partnerFreezes,
      autoProtect: config.streak_freeze_auto_protect,
      dailyCheckinCoins: config.daily_checkin_reward_coins,
      milestoneBonusCoins: config.milestone_bonus_coins,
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

    if (evalRes.freezesUsed > 0) {
      let remainingToDeduct = evalRes.freezesUsed;
      const fromActor = Math.min(actorFreezes, remainingToDeduct);
      if (fromActor > 0) {
        await db.users.updateOne(
          { _id: userId, streakFreezeCount: { $gte: fromActor } },
          {
            $inc: { streakFreezeCount: -fromActor },
            $set: { streakFreezeLastUsedDay: dayKey },
          }
        );
        remainingToDeduct -= fromActor;
      }
      if (remainingToDeduct > 0 && partnerUser) {
        const fromPartner = Math.min(partnerFreezes, remainingToDeduct);
        if (fromPartner > 0) {
          await db.users.updateOne(
            { _id: partnerId, streakFreezeCount: { $gte: fromPartner } },
            {
              $inc: { streakFreezeCount: -fromPartner },
              $set: { streakFreezeLastUsedDay: dayKey },
            }
          );
        }
      }
    }

    await pairCol.updateOne(
      { _id: streakId },
      {
        $set: {
          currentDays: evalRes.newCurrentDays,
          longestDays: evalRes.newLongestDays,
          lastCompletedDay: evalRes.newLastCompletedDayKey,
          frozenUntilDay: null,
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

      const baseDaily = config.daily_checkin_reward_coins;
      if (baseDaily > 0) {
        await db.wallet_transactions.insertOne({
          _id: `wtx_${crypto.randomUUID().slice(0, 10)}`,
          userId,
          type: 'DAILY_CHECKIN',
          amount: baseDaily,
          title: 'Daily check-in reward',
          subtitle: 'Today',
          createdAt: nowIso,
        });
      }

      if (evalRes.milestoneUnlocked && config.milestone_bonus_coins > 0) {
        await db.wallet_transactions.insertOne({
          _id: `wtx_${crypto.randomUUID().slice(0, 10)}`,
          userId,
          type: 'MILESTONE_REWARD',
          amount: config.milestone_bonus_coins,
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
      freezesUsed: evalRes.freezesUsed,
      protectedByFreeze: evalRes.protectedByFreeze,
    };
    realtimeHub.broadcast({ type: 'STREAK_UPDATED', payload: { type, streakId, ...outcome } });
    if (evalRes.streakAdvanced) {
      void cacheDelByPrefix('npost:leaderboard:').catch(() => undefined);
    }

    if (partnerId && partnerId !== userId) {
      const actorName = actorUser?.displayName || actorUser?.username || 'Your partner';
      const copy = buildPartnerCheckInNotificationContent({
        streakType: type,
        actorDisplayName: actorName,
        actorUsername: actorUser?.username,
        newDays: evalRes.newCurrentDays,
        streakAdvanced: evalRes.streakAdvanced,
        protectedByFreeze: evalRes.protectedByFreeze,
      });
      await dispatchNotification({
        userId: partnerId,
        category: 'STREAK',
        type: 'PARTNER_CHECKIN',
        actorId: userId,
        title: copy.title,
        body: copy.body,
        targetRoute: type === 'FRIEND' ? `/streak/friend/${streakId}` : `/streak/couple/${streakId}`,
        createdAt: nowIso,
      }).catch(() => undefined);
    }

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

  const [alreadyDoc, checkedCount, actorUser] = await Promise.all([
    db.streak_checkins.findOne({ _id: `GROUP__${streakId}__${userId}__${dayKey}` }),
    db.streak_checkins.countDocuments({ streakType: 'GROUP', streakId, dayKey }),
    db.users.findOne({ _id: userId }),
  ]);

  const evalGroup = evaluateGroupCheckIn({
    currentDays: group.currentDays,
    lastCompletedDayKey: group.lastCompletedDay,
    frozenUntilDay: group.frozenUntilDay ?? null,
    todayDayKey: dayKey,
    checkedMembersTodayCount: checkedCount,
    minMembersPerDay: group.minMembersPerDay,
    actorAlreadyCheckedToday: Boolean(alreadyDoc),
    availableFreezes: actorUser?.streakFreezeCount ?? 0,
    autoProtect: config.streak_freeze_auto_protect,
    dailyCheckinCoins: config.daily_checkin_reward_coins,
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

  if (evalGroup.freezesUsed > 0) {
    await db.users.updateOne(
      { _id: userId, streakFreezeCount: { $gte: evalGroup.freezesUsed } },
      {
        $inc: { streakFreezeCount: -evalGroup.freezesUsed },
        $set: { streakFreezeLastUsedDay: dayKey },
      }
    );
  }

  await db.group_streaks.updateOne(
    { _id: streakId },
    {
      $set: {
        currentDays: evalGroup.newCurrentDays,
        lastCompletedDay: evalGroup.newLastCompletedDayKey,
        frozenUntilDay: null,
      },
      $max: { longestDays: evalGroup.newCurrentDays },
    }
  );

  if (evalGroup.coinsAwarded > 0) {
    await db.wallets.updateOne(
      { _id: userId },
      {
        $inc: { balance: evalGroup.coinsAwarded, totalEarned: evalGroup.coinsAwarded },
        $set: { updatedAt: nowIso },
      }
    );
    await db.wallet_transactions.insertOne({
      _id: `wtx_${crypto.randomUUID().slice(0, 10)}`,
      userId,
      type: 'DAILY_CHECKIN',
      amount: evalGroup.coinsAwarded,
      title: `Group check-in · ${group.name}`,
      subtitle: 'Today',
      createdAt: nowIso,
    });
  }

  const outcome: CheckInOutcome = {
    alreadyCheckedIn: false,
    streakAdvanced: evalGroup.streakAdvanced,
    newDays: evalGroup.newCurrentDays,
    coinsAwarded: evalGroup.coinsAwarded,
    milestoneUnlocked: null,
    freezesUsed: evalGroup.freezesUsed,
    protectedByFreeze: evalGroup.protectedByFreeze,
  };
  realtimeHub.broadcast({ type: 'STREAK_UPDATED', payload: { type, streakId, ...outcome } });
  if (evalGroup.streakAdvanced) {
    void cacheDelByPrefix('npost:leaderboard:').catch(() => undefined);
  }

  const members = await db.group_members.find({ groupId: streakId }).toArray();
  const otherMemberIds = Array.from(
    new Set(members.map((m) => m.userId).filter((id) => id && id !== userId))
  );
  if (otherMemberIds.length > 0) {
    const actorName = actorUser?.displayName || actorUser?.username || 'A group member';
    const copy = buildPartnerCheckInNotificationContent({
      streakType: 'GROUP',
      actorDisplayName: actorName,
      actorUsername: actorUser?.username,
      streakName: group.name,
      newDays: evalGroup.newCurrentDays,
      streakAdvanced: evalGroup.streakAdvanced,
      checkedCountToday: checkedCount + 1,
      minMembersPerDay: group.minMembersPerDay,
      protectedByFreeze: evalGroup.protectedByFreeze,
    });
    await dispatchNotificationsBatch(
      otherMemberIds.map((memberId) => ({
        userId: memberId,
        category: 'STREAK',
        type: 'GROUP_PARTNER_CHECKIN',
        actorId: userId,
        title: copy.title,
        body: copy.body,
        targetRoute: `/streak/group/${streakId}`,
        createdAt: nowIso,
      }))
    ).catch(() => undefined);
  }

  return outcome;
}

export async function applyManualStreakFreeze(params: {
  userId: string;
  type: 'FRIEND' | 'COUPLE' | 'GROUP';
  streakId: string;
  timezone: string;
}): Promise<{
  ok: true;
  freezesUsed: number;
  remainingFreezes: number;
  frozenUntilDay: string;
}> {
  const { userId, type, streakId, timezone } = params;
  const dayKey = getLocalDayKey(new Date(), timezone || 'UTC');
  const [db, config] = await Promise.all([getCollections(), getPlatformConfig()]);

  if (!config.streak_freeze_enabled) {
    throw Object.assign(new Error('Streak Freeze is currently disabled by administrator.'), {
      status: 403,
    });
  }

  const user = await db.users.findOne({ _id: userId });
  if (!user) {
    throw Object.assign(new Error('User not found.'), { status: 404 });
  }

  let currentDays = 0;
  let lastCompletedDay: string | null = null;
  let frozenUntilDay: string | null = null;

  if (type === 'FRIEND' || type === 'COUPLE') {
    const pairCol = type === 'FRIEND' ? db.friend_streaks : db.couple_streaks;
    const row = await pairCol.findOne({ _id: streakId });
    if (!row || (row.userAId !== userId && row.userBId !== userId)) {
      throw Object.assign(new Error('Streak not found.'), { status: 404 });
    }
    currentDays = row.currentDays;
    lastCompletedDay = row.lastCompletedDay;
    frozenUntilDay = row.frozenUntilDay ?? null;
  } else {
    const group = await db.group_streaks.findOne({ _id: streakId });
    if (!group) {
      throw Object.assign(new Error('Streak not found.'), { status: 404 });
    }
    const isMember = await db.group_members.findOne({ _id: `${streakId}__${userId}` });
    if (!isMember) {
      throw Object.assign(new Error('You are not a member of this group.'), { status: 403 });
    }
    currentDays = group.currentDays;
    lastCompletedDay = group.lastCompletedDay;
    frozenUntilDay = group.frozenUntilDay ?? null;
  }

  const evalRes = evaluateManualStreakFreeze({
    currentDays,
    lastCompletedDayKey: lastCompletedDay,
    frozenUntilDay,
    todayDayKey: dayKey,
    availableFreezes: user.streakFreezeCount ?? 0,
  });

  if (!evalRes.ok) {
    throw Object.assign(new Error(evalRes.reason), { status: 400 });
  }

  const decRes = await db.users.updateOne(
    { _id: userId, streakFreezeCount: { $gte: evalRes.freezesUsed } },
    {
      $inc: { streakFreezeCount: -evalRes.freezesUsed },
      $set: { streakFreezeLastUsedDay: dayKey },
    }
  );
  if (decRes.modifiedCount === 0) {
    throw Object.assign(new Error('Insufficient Streak Freezes.'), { status: 400 });
  }

  if (type === 'FRIEND' || type === 'COUPLE') {
    const pairCol = type === 'FRIEND' ? db.friend_streaks : db.couple_streaks;
    await pairCol.updateOne(
      { _id: streakId },
      {
        $set: {
          frozenUntilDay: evalRes.nextFrozenUntilDay,
          lastCompletedDay: evalRes.nextLastCompletedDayKey,
        },
      }
    );
  } else {
    await db.group_streaks.updateOne(
      { _id: streakId },
      {
        $set: {
          frozenUntilDay: evalRes.nextFrozenUntilDay,
          lastCompletedDay: evalRes.nextLastCompletedDayKey,
        },
      }
    );
  }

  const updatedUser = await db.users.findOne({ _id: userId });
  realtimeHub.broadcast({
    type: 'STREAK_UPDATED',
    payload: { type, streakId, frozenUntilDay: evalRes.nextFrozenUntilDay },
  });

  return {
    ok: true,
    freezesUsed: evalRes.freezesUsed,
    remainingFreezes: updatedUser?.streakFreezeCount ?? 0,
    frozenUntilDay: evalRes.nextFrozenUntilDay,
  };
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
