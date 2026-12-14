import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getCollections, isDuplicateKeyError } from '../db/database';
import { getPublicUserSummary } from '../db/queries';
import {
  evaluateGroupCheckIn,
  evaluatePairCheckIn,
  getLocalDayKey,
  getNextMilestone,
} from '../core/streakRules';
import { asyncHandler, rateLimit, requireActiveAccount, requireAuth } from '../middleware/auth';
import { realtimeHub } from '../ws';
import type {
  CoupleStreakDTO,
  FriendStreakDTO,
  GroupStreakDTO,
  LeaderboardEntryDTO,
} from '../../shared/types';

const router = Router();

async function buildFriendStreakDTO(
  streakId: string,
  viewerId: string,
  dayKey: string
): Promise<FriendStreakDTO | null> {
  const db = await getCollections();
  const row = await db.friend_streaks.findOne({ _id: streakId });
  if (!row) return null;

  const partnerId = row.userAId === viewerId ? row.userBId : row.userAId;
  const partner = await getPublicUserSummary(partnerId);
  if (!partner) return null;

  const [myCheckedDoc, partnerCheckedDoc] = await Promise.all([
    db.streak_checkins.findOne({
      _id: `FRIEND__${row._id}__${viewerId}__${dayKey}`,
    }),
    db.streak_checkins.findOne({
      _id: `FRIEND__${row._id}__${partnerId}__${dayKey}`,
    }),
  ]);
  const myChecked = Boolean(myCheckedDoc);
  const partnerChecked = Boolean(partnerCheckedDoc);

  const milestone = getNextMilestone(row.currentDays);
  const history = Array.from({ length: 14 }, (_, idx) => idx < Math.min(14, row.currentDays));

  return {
    id: row._id,
    kind: 'FRIEND',
    partner,
    currentDays: row.currentDays,
    longestDays: row.longestDays,
    myCheckedInToday: myChecked,
    partnerCheckedInToday: partnerChecked,
    checkedCountToday: (myChecked ? 1 : 0) + (partnerChecked ? 1 : 0),
    nextMilestone: milestone.target,
    daysToMilestone: milestone.remaining,
    recentActivity: partnerChecked
      ? `${partner.displayName.split(' ')[0]} checked in · Today`
      : 'Waiting for daily check-in',
    monthHistory: history,
    status: row.status,
  };
}

async function buildCoupleStreakDTO(
  streakId: string,
  viewerId: string,
  dayKey: string
): Promise<CoupleStreakDTO | null> {
  const db = await getCollections();
  const row = await db.couple_streaks.findOne({ _id: streakId });
  if (!row) return null;

  const partnerId = row.userAId === viewerId ? row.userBId : row.userAId;
  const partner = await getPublicUserSummary(partnerId);
  if (!partner) return null;

  const [myCheckedDoc, partnerCheckedDoc] = await Promise.all([
    db.streak_checkins.findOne({
      _id: `COUPLE__${row._id}__${viewerId}__${dayKey}`,
    }),
    db.streak_checkins.findOne({
      _id: `COUPLE__${row._id}__${partnerId}__${dayKey}`,
    }),
  ]);
  const myChecked = Boolean(myCheckedDoc);
  const partnerChecked = Boolean(partnerCheckedDoc);

  const targets = [30, 60, 90, 120];
  let foundCurrent = false;
  const milestones = targets.map((target) => {
    if (row.currentDays >= target) {
      return { target, state: 'UNLOCKED' as const };
    }
    if (!foundCurrent) {
      foundCurrent = true;
      return { target, state: 'IN_PROGRESS' as const };
    }
    return { target, state: 'NEXT_UP' as const };
  });

  const next = getNextMilestone(row.currentDays);
  return {
    id: row._id,
    kind: 'COUPLE',
    partner,
    currentDays: row.currentDays,
    longestDays: row.longestDays,
    myCheckedInToday: myChecked,
    partnerCheckedInToday: partnerChecked,
    checkedCountToday: (myChecked ? 1 : 0) + (partnerChecked ? 1 : 0),
    nextMilestone: next.target,
    milestones,
    recentActivity: partnerChecked
      ? `${partner.displayName.split(' ')[0]} checked in · Today, 8:12 AM`
      : 'Waiting for today’s shared check-in',
    status: row.status,
  };
}

async function buildGroupStreakDTO(
  groupId: string,
  viewerId: string,
  dayKey: string
): Promise<GroupStreakDTO | null> {
  const db = await getCollections();
  const g = await db.group_streaks.findOne({ _id: groupId });
  if (!g) return null;

  const [memberRows, checkinsToday] = await Promise.all([
    db.group_members.find({ groupId: g._id }).toArray(),
    db.streak_checkins.find({ streakType: 'GROUP', streakId: g._id, dayKey }).toArray(),
  ]);
  const checkinMap = new Map(checkinsToday.map((ci) => [ci.userId, ci.createdAt]));

  const members = (
    await Promise.all(
      memberRows.map(async (m) => {
        const user = await getPublicUserSummary(m.userId);
        if (!user) return null;
        const checkedInAt = checkinMap.get(m.userId) ?? null;
        return {
          user,
          checkedInToday: Boolean(checkedInAt),
          checkedInAt,
          role: m.role,
        };
      })
    )
  ).filter((m): m is NonNullable<typeof m> => m !== null);

  const checkedInTodayCount = members.filter((m) => m.checkedInToday).length;
  const myCheckedInToday = members.some((m) => m.user.id === viewerId && m.checkedInToday);

  return {
    id: g._id,
    kind: 'GROUP',
    name: g.name,
    description: g.description,
    visibility: g.visibility,
    minMembersPerDay: g.minMembersPerDay,
    currentDays: g.currentDays,
    totalMembers: members.length,
    checkedInTodayCount,
    myCheckedInToday,
    telegramGroupLinked: Boolean(g.telegramChatId),
    telegramChatTitle: g.telegramChatTitle,
    members,
    status: g.status,
  };
}

router.get(
  '/connections',
  requireAuth,
  asyncHandler(async (req, res) => {
    const viewerId = req.auth!.userId;
    const dayKey = getLocalDayKey(new Date(), req.auth!.timezone);
    const db = await getCollections();

    const [friendDocs, coupleDocs, memberDocs, pendingInvites] = await Promise.all([
      db.friend_streaks
        .find({ $or: [{ userAId: viewerId }, { userBId: viewerId }] })
        .sort({ currentDays: -1 })
        .toArray(),
      db.couple_streaks
        .find({ $or: [{ userAId: viewerId }, { userBId: viewerId }] })
        .sort({ currentDays: -1 })
        .toArray(),
      db.group_members.find({ userId: viewerId }).toArray(),
      db.streak_invitations
        .find({ recipientId: viewerId, status: 'PENDING' })
        .sort({ createdAt: -1 })
        .toArray(),
    ]);

    const activeGroupDocs =
      memberDocs.length > 0
        ? await db.group_streaks
            .find({ _id: { $in: memberDocs.map((m) => m.groupId) }, status: 'ACTIVE' })
            .sort({ currentDays: -1 })
            .toArray()
        : [];

    const [friends, couples, groups, invitations] = await Promise.all([
      Promise.all(friendDocs.map((r) => buildFriendStreakDTO(r._id, viewerId, dayKey))),
      Promise.all(coupleDocs.map((r) => buildCoupleStreakDTO(r._id, viewerId, dayKey))),
      Promise.all(activeGroupDocs.map((g) => buildGroupStreakDTO(g._id, viewerId, dayKey))),
      Promise.all(
        pendingInvites.map(async (inv) => ({
          id: inv._id,
          invitationType: inv.invitationType,
          senderId: inv.senderId,
          groupId: inv.groupId,
          status: inv.status,
          createdAt: inv.createdAt,
          sender: await getPublicUserSummary(inv.senderId),
        }))
      ),
    ]);

    res.json({
      friends: friends.filter(Boolean),
      couples: couples.filter(Boolean),
      groups: groups.filter(Boolean),
      invitations,
    });
  })
);

router.get(
  '/streaks/friends/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const dayKey = getLocalDayKey(new Date(), req.auth!.timezone);
    const streak = await buildFriendStreakDTO(String(req.params.id), req.auth!.userId, dayKey);
    if (!streak) {
      res.status(404).json({ error: 'Friend streak not found.' });
      return;
    }
    res.json({ streak });
  })
);

router.get(
  '/streaks/couples/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const dayKey = getLocalDayKey(new Date(), req.auth!.timezone);
    const streak = await buildCoupleStreakDTO(String(req.params.id), req.auth!.userId, dayKey);
    if (!streak) {
      res.status(404).json({ error: 'Couple streak not found.' });
      return;
    }
    res.json({ streak });
  })
);

router.get(
  '/streaks/groups/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const dayKey = getLocalDayKey(new Date(), req.auth!.timezone);
    const group = await buildGroupStreakDTO(String(req.params.id), req.auth!.userId, dayKey);
    if (!group) {
      res.status(404).json({ error: 'Group streak not found.' });
      return;
    }
    res.json({ group });
  })
);

router.post(
  '/streaks/:type/:id/check-in',
  requireAuth,
  requireActiveAccount,
  rateLimit(20, 60_000),
  asyncHandler(async (req, res) => {
    const type = String(req.params.type).toUpperCase();
    const streakId = String(req.params.id);
    const userId = req.auth!.userId;
    const dayKey = getLocalDayKey(new Date(), req.auth!.timezone);
    const nowIso = new Date().toISOString();

    if (type !== 'FRIEND' && type !== 'COUPLE' && type !== 'GROUP') {
      res.status(400).json({ error: 'Invalid streak type.' });
      return;
    }

    const db = await getCollections();

    if (type === 'FRIEND' || type === 'COUPLE') {
      const pairCol = type === 'FRIEND' ? db.friend_streaks : db.couple_streaks;
      const row = await pairCol.findOne({ _id: streakId });
      if (!row || (row.userAId !== userId && row.userBId !== userId)) {
        res.status(404).json({ error: 'Streak not found.' });
        return;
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
        res.json({
          alreadyCheckedIn: true,
          streakAdvanced: false,
          newDays: row.currentDays,
          coinsAwarded: 0,
          milestoneUnlocked: null,
        });
        return;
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
          res.json({
            alreadyCheckedIn: true,
            streakAdvanced: false,
            newDays: row.currentDays,
            coinsAwarded: 0,
            milestoneUnlocked: null,
          });
          return;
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

      const outcome = {
        alreadyCheckedIn: false,
        streakAdvanced: evalRes.streakAdvanced,
        newDays: evalRes.newCurrentDays,
        nextMilestone: getNextMilestone(evalRes.newCurrentDays).target,
        coinsAwarded: evalRes.coinsAwarded,
        milestoneUnlocked: evalRes.milestoneUnlocked,
      };
      realtimeHub.broadcast({ type: 'STREAK_UPDATED', payload: { type, streakId, ...outcome } });
      res.json(outcome);
      return;
    }

    // GROUP check-in
    const group = await db.group_streaks.findOne({ _id: streakId });
    if (!group) {
      res.status(404).json({ error: 'Streak not found.' });
      return;
    }

    const isMember = await db.group_members.findOne({ _id: `${streakId}__${userId}` });
    if (!isMember) {
      res.status(403).json({ error: 'You are not a member of this group.' });
      return;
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
      res.json({
        alreadyCheckedIn: true,
        streakAdvanced: false,
        newDays: group.currentDays,
        coinsAwarded: 0,
        milestoneUnlocked: null,
      });
      return;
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
        res.json({
          alreadyCheckedIn: true,
          streakAdvanced: false,
          newDays: group.currentDays,
          coinsAwarded: 0,
          milestoneUnlocked: null,
        });
        return;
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

    const outcome = {
      alreadyCheckedIn: false,
      streakAdvanced: evalGroup.streakAdvanced,
      newDays: evalGroup.newCurrentDays,
      coinsAwarded: 20,
      milestoneUnlocked: null,
    };
    realtimeHub.broadcast({ type: 'STREAK_UPDATED', payload: { type, streakId, ...outcome } });
    res.json(outcome);
  })
);

const inviteSchema = z.object({
  recipientId: z.string().min(1),
  invitationType: z.enum(['FRIEND', 'COUPLE']),
});

router.post(
  '/streaks/invitations',
  requireAuth,
  requireActiveAccount,
  asyncHandler(async (req, res) => {
    const parsed = inviteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid invitation payload.' });
      return;
    }
    const senderId = req.auth!.userId;
    if (parsed.data.recipientId === senderId) {
      res.status(400).json({ error: 'Cannot invite yourself.' });
      return;
    }

    const db = await getCollections();
    const invId = `inv_${crypto.randomUUID().slice(0, 10)}`;
    const nowIso = new Date().toISOString();

    await Promise.all([
      db.streak_invitations.insertOne({
        _id: invId,
        invitationType: parsed.data.invitationType,
        senderId,
        recipientId: parsed.data.recipientId,
        groupId: null,
        status: 'PENDING',
        createdAt: nowIso,
      }),
      db.notifications.insertOne({
        _id: `n_${crypto.randomUUID().slice(0, 10)}`,
        userId: parsed.data.recipientId,
        category: 'STREAK',
        type: 'STREAK_INVITE',
        actorId: senderId,
        title: `${req.auth!.displayName} invited you to a ${parsed.data.invitationType.toLowerCase()} streak`,
        body: 'Accept the invitation to begin together.',
        invitationId: invId,
        invitationType: parsed.data.invitationType,
        targetRoute: null,
        isRead: false,
        createdAt: nowIso,
      }),
    ]);

    realtimeHub.broadcast({ type: 'NOTIFICATION_NEW', payload: { userId: parsed.data.recipientId } });
    res.status(201).json({ invitationId: invId });
  })
);

router.post(
  '/streaks/invitations/:id/respond',
  requireAuth,
  asyncHandler(async (req, res) => {
    const invId = String(req.params.id);
    const action = req.body?.action === 'ACCEPT' ? 'ACCEPTED' : 'DECLINED';
    const viewerId = req.auth!.userId;

    const db = await getCollections();
    const inv = await db.streak_invitations.findOne({
      _id: invId,
      recipientId: viewerId,
      status: 'PENDING',
    });
    if (!inv) {
      res.status(404).json({ error: 'Invitation not found or already handled.' });
      return;
    }

    await db.streak_invitations.updateOne({ _id: invId }, { $set: { status: action } });

    const nowIso = new Date().toISOString();
    if (action === 'ACCEPTED') {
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
          { _id: `${inv.groupId}__${viewerId}` },
          {
            $setOnInsert: {
              _id: `${inv.groupId}__${viewerId}`,
              groupId: inv.groupId,
              userId: viewerId,
              role: 'MEMBER',
              joinedAt: nowIso,
            },
          },
          { upsert: true }
        );
      }
    }

    await db.notifications.updateMany(
      { invitationId: invId, userId: viewerId },
      { $set: { isRead: true } }
    );
    res.json({ status: action });
  })
);

const createGroupSchema = z.object({
  name: z.string().trim().min(2).max(50),
  description: z.string().trim().max(160).optional().default(''),
  visibility: z.enum(['PUBLIC', 'INVITE_ONLY']).default('PUBLIC'),
  minMembersPerDay: z.number().int().min(2).max(20).default(3),
  invitedUserIds: z.array(z.string()).max(20).optional().default([]),
});

router.post(
  '/streaks/groups',
  requireAuth,
  requireActiveAccount,
  asyncHandler(async (req, res) => {
    const parsed = createGroupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid group data.' });
      return;
    }

    const groupId = `gs_${crypto.randomUUID().slice(0, 10)}`;
    const ownerId = req.auth!.userId;
    const dayKey = getLocalDayKey(new Date(), req.auth!.timezone);
    const nowIso = new Date().toISOString();
    const db = await getCollections();

    await db.group_streaks.insertOne({
      _id: groupId,
      name: parsed.data.name,
      description: parsed.data.description,
      ownerId,
      visibility: parsed.data.visibility,
      minMembersPerDay: parsed.data.minMembersPerDay,
      currentDays: 1,
      longestDays: 1,
      lastCompletedDay: null,
      telegramChatId: null,
      telegramChatTitle: null,
      status: 'ACTIVE',
      createdAt: nowIso,
    });

    const uniqueInvited = Array.from(
      new Set(parsed.data.invitedUserIds.filter((uid) => uid !== ownerId))
    );
    await db.group_members.insertMany([
      {
        _id: `${groupId}__${ownerId}`,
        groupId,
        userId: ownerId,
        role: 'OWNER',
        joinedAt: nowIso,
      },
      ...uniqueInvited.map((uid) => ({
        _id: `${groupId}__${uid}`,
        groupId,
        userId: uid,
        role: 'MEMBER' as const,
        joinedAt: nowIso,
      })),
    ]);

    const group = await buildGroupStreakDTO(groupId, ownerId, dayKey);
    res.status(201).json({ group });
  })
);

router.post(
  '/streaks/groups/:id/notify',
  requireAuth,
  asyncHandler(async (req, res) => {
    const groupId = String(req.params.id);
    const db = await getCollections();
    const group = await db.group_streaks.findOne({ _id: groupId });
    if (!group) {
      res.status(404).json({ error: 'Group not found.' });
      return;
    }

    const dayKey = getLocalDayKey(new Date(), req.auth!.timezone);
    const [members, checkins] = await Promise.all([
      db.group_members.find({ groupId }).toArray(),
      db.streak_checkins.find({ streakType: 'GROUP', streakId: groupId, dayKey }).toArray(),
    ]);
    const checkedUsers = new Set(checkins.map((c) => c.userId));
    const pendingMembers = members.filter(
      (m) => m.userId !== req.auth!.userId && !checkedUsers.has(m.userId)
    );

    if (pendingMembers.length > 0) {
      const nowIso = new Date().toISOString();
      await db.notifications.insertMany(
        pendingMembers.map((m) => ({
          _id: `n_${crypto.randomUUID().slice(0, 10)}`,
          userId: m.userId,
          category: 'STREAK',
          type: 'GROUP_REMINDER',
          actorId: req.auth!.userId,
          title: `Reminder from ${group.name}`,
          body: `${req.auth!.displayName} nudged you to check in today!`,
          invitationId: null,
          invitationType: null,
          targetRoute: `/streak/group/${groupId}`,
          isRead: false,
          createdAt: nowIso,
        }))
      );
    }

    res.json({ notifiedCount: pendingMembers.length });
  })
);

router.post(
  '/streaks/groups/:id/leave',
  requireAuth,
  asyncHandler(async (req, res) => {
    const groupId = String(req.params.id);
    const db = await getCollections();
    await db.group_members.deleteOne({ _id: `${groupId}__${req.auth!.userId}` });
    res.json({ ok: true });
  })
);

router.get(
  '/leaderboard',
  requireAuth,
  asyncHandler(async (req, res) => {
    const category = String(req.query.category || 'friends').toLowerCase();
    const period = String(req.query.period || 'weekly').toLowerCase();
    const viewerId = req.auth!.userId;
    const db = await getCollections();

    const periodFactor = period === 'weekly' ? 0.65 : period === 'monthly' ? 0.85 : 1;
    let entries: LeaderboardEntryDTO[] = [];

    if (category === 'couple') {
      const [rows, users] = await Promise.all([
        db.couple_streaks.find().sort({ currentDays: -1 }).toArray(),
        db.users.find().sort({ currentStreakDays: -1 }).limit(10).toArray(),
      ]);

      const combined = (
        await Promise.all([
          ...rows.map(async (r) => {
            const partnerId = r.userAId === viewerId ? r.userBId : r.userAId;
            const user = await getPublicUserSummary(partnerId);
            if (!user) return null;
            return {
              user,
              label: `You × ${user.displayName.split(' ')[0]}`,
              streakDays: Math.max(1, Math.round(r.currentDays * periodFactor)),
              isCurrentUser: r.userAId === viewerId || r.userBId === viewerId,
            };
          }),
          ...users.slice(0, 6).map(async (u) => {
            const user = await getPublicUserSummary(u._id);
            if (!user) return null;
            return {
              user,
              label: user.displayName,
              streakDays: Math.max(1, Math.round(u.currentStreakDays * 0.7 * periodFactor)),
              isCurrentUser: u._id === viewerId,
            };
          }),
        ])
      )
        .filter((item): item is NonNullable<typeof item> => item !== null)
        .sort((a, b) => b.streakDays - a.streakDays)
        .slice(0, 10);

      entries = combined.map((c, idx) => ({
        rank: idx + 1,
        delta: idx % 2 === 0 ? 1 : -1,
        ...c,
      }));
    } else if (category === 'group') {
      const groups = await db.group_streaks
        .find({ status: 'ACTIVE' })
        .sort({ currentDays: -1 })
        .toArray();
      entries = (
        await Promise.all(
          groups.map(async (g, idx) => {
            const owner = await getPublicUserSummary(g.ownerId);
            if (!owner) return null;
            return {
              rank: idx + 1,
              delta: idx === 0 ? 2 : 1,
              user: owner,
              label: g.name,
              streakDays: Math.max(1, Math.round(g.currentDays * periodFactor)),
              isCurrentUser: g.ownerId === viewerId,
            };
          })
        )
      ).filter((e): e is LeaderboardEntryDTO => e !== null);
    } else {
      const users = await db.users
        .find({ status: 'ACTIVE' })
        .sort({ currentStreakDays: -1 })
        .limit(12)
        .toArray();
      const deltas = [0, 1, 0, 2, -1, 1, 3, -1, 0, 1];
      entries = (
        await Promise.all(
          users.map(async (u, idx) => {
            const summary = await getPublicUserSummary(u._id);
            if (!summary) return null;
            return {
              rank: idx + 1,
              delta: deltas[idx] ?? 0,
              user: summary,
              label: u._id === viewerId ? 'You' : summary.displayName,
              streakDays: Math.max(1, Math.round(u.currentStreakDays * periodFactor)),
              isCurrentUser: u._id === viewerId,
            };
          })
        )
      ).filter((e): e is LeaderboardEntryDTO => e !== null);
    }

    res.json({ entries, category, period });
  })
);

export default router;
