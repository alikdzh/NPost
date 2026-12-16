import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getCollections } from '../db/database';
import { getPublicUserSummariesBatch, getPublicUserSummary } from '../db/queries';
import { cacheGetOrSet } from '../core/cache';
import { computeDayGap, getLocalDayKey, getNextMilestone } from '../core/streakRules';
import {
  applyManualStreakFreeze,
  performStreakCheckIn,
  respondToStreakInvitation,
} from '../core/streakService';
import { dispatchNotification, dispatchNotificationsBatch } from '../core/notifications';
import { asyncHandler, rateLimit, requireActiveAccount, requireAuth } from '../middleware/auth';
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
  const gap = row.lastCompletedDay ? computeDayGap(row.lastCompletedDay, dayKey) : 0;
  const freezeProtectedToday =
    Boolean(row.frozenUntilDay && computeDayGap(row.frozenUntilDay, dayKey) <= 0) ||
    row.status === 'FROZEN';
  const missedDaysPending = row.currentDays > 0 && gap > 1 && !freezeProtectedToday ? gap - 1 : 0;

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
      : freezeProtectedToday
        ? 'Protected by Streak Freeze today'
        : 'Waiting for daily check-in',
    monthHistory: history,
    freezeProtectedToday,
    missedDaysPending,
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
  const gap = row.lastCompletedDay ? computeDayGap(row.lastCompletedDay, dayKey) : 0;
  const freezeProtectedToday = Boolean(
    row.frozenUntilDay && computeDayGap(row.frozenUntilDay, dayKey) <= 0
  );
  const missedDaysPending = row.currentDays > 0 && gap > 1 && !freezeProtectedToday ? gap - 1 : 0;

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
      : freezeProtectedToday
        ? 'Protected by Streak Freeze today'
        : 'Waiting for today’s shared check-in',
    freezeProtectedToday,
    missedDaysPending,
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
  const gap = g.lastCompletedDay ? computeDayGap(g.lastCompletedDay, dayKey) : 0;
  const freezeProtectedToday = Boolean(
    g.frozenUntilDay && computeDayGap(g.frozenUntilDay, dayKey) <= 0
  );
  const missedDaysPending = g.currentDays > 0 && gap > 1 && !freezeProtectedToday ? gap - 1 : 0;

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
    freezeProtectedToday,
    missedDaysPending,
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

    const groupIds = memberDocs.map((m) => m.groupId);
    const allStreakIds = [
      ...friendDocs.map((f) => f._id),
      ...coupleDocs.map((c) => c._id),
      ...groupIds,
    ];

    const [activeGroupDocs, allGroupMembers, checkinsToday] = await Promise.all([
      groupIds.length > 0
        ? db.group_streaks
            .find({ _id: { $in: groupIds }, status: 'ACTIVE' })
            .sort({ currentDays: -1 })
            .toArray()
        : Promise.resolve([]),
      groupIds.length > 0
        ? db.group_members.find({ groupId: { $in: groupIds } }).toArray()
        : Promise.resolve([]),
      allStreakIds.length > 0
        ? db.streak_checkins.find({ streakId: { $in: allStreakIds }, dayKey }).toArray()
        : Promise.resolve([]),
    ]);

    const neededUserIds = Array.from(
      new Set([
        ...friendDocs.map((r) => (r.userAId === viewerId ? r.userBId : r.userAId)),
        ...coupleDocs.map((r) => (r.userAId === viewerId ? r.userBId : r.userAId)),
        ...allGroupMembers.map((m) => m.userId),
        ...pendingInvites.map((inv) => inv.senderId),
      ])
    );
    const userMap = await getPublicUserSummariesBatch(neededUserIds);

    const checkinKeySet = new Set(
      checkinsToday.map((c) => `${c.streakType}__${c.streakId}__${c.userId}`)
    );
    const groupCheckinMap = new Map<string, Map<string, string>>();
    for (const c of checkinsToday) {
      if (c.streakType === 'GROUP') {
        let gMap = groupCheckinMap.get(c.streakId);
        if (!gMap) {
          gMap = new Map();
          groupCheckinMap.set(c.streakId, gMap);
        }
        gMap.set(c.userId, c.createdAt);
      }
    }

    const friends: FriendStreakDTO[] = [];
    for (const row of friendDocs) {
      const partnerId = row.userAId === viewerId ? row.userBId : row.userAId;
      const partner = userMap.get(partnerId);
      if (!partner) continue;
      const myChecked = checkinKeySet.has(`FRIEND__${row._id}__${viewerId}`);
      const partnerChecked = checkinKeySet.has(`FRIEND__${row._id}__${partnerId}`);
      const milestone = getNextMilestone(row.currentDays);
      const history = Array.from({ length: 14 }, (_, idx) => idx < Math.min(14, row.currentDays));
      const gap = row.lastCompletedDay ? computeDayGap(row.lastCompletedDay, dayKey) : 0;
      const freezeProtectedToday =
        Boolean(row.frozenUntilDay && computeDayGap(row.frozenUntilDay, dayKey) <= 0) ||
        row.status === 'FROZEN';
      const missedDaysPending = row.currentDays > 0 && gap > 1 && !freezeProtectedToday ? gap - 1 : 0;
      friends.push({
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
          : freezeProtectedToday
            ? 'Protected by Streak Freeze today'
            : 'Waiting for daily check-in',
        monthHistory: history,
        freezeProtectedToday,
        missedDaysPending,
        status: row.status,
      });
    }

    const couples: CoupleStreakDTO[] = [];
    for (const row of coupleDocs) {
      const partnerId = row.userAId === viewerId ? row.userBId : row.userAId;
      const partner = userMap.get(partnerId);
      if (!partner) continue;
      const myChecked = checkinKeySet.has(`COUPLE__${row._id}__${viewerId}`);
      const partnerChecked = checkinKeySet.has(`COUPLE__${row._id}__${partnerId}`);
      const targets = [30, 60, 90, 120];
      let foundCurrent = false;
      const milestones = targets.map((target) => {
        if (row.currentDays >= target) return { target, state: 'UNLOCKED' as const };
        if (!foundCurrent) {
          foundCurrent = true;
          return { target, state: 'IN_PROGRESS' as const };
        }
        return { target, state: 'NEXT_UP' as const };
      });
      const next = getNextMilestone(row.currentDays);
      const gap = row.lastCompletedDay ? computeDayGap(row.lastCompletedDay, dayKey) : 0;
      const freezeProtectedToday = Boolean(
        row.frozenUntilDay && computeDayGap(row.frozenUntilDay, dayKey) <= 0
      );
      const missedDaysPending = row.currentDays > 0 && gap > 1 && !freezeProtectedToday ? gap - 1 : 0;
      couples.push({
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
          : freezeProtectedToday
            ? 'Protected by Streak Freeze today'
            : 'Waiting for today’s shared check-in',
        freezeProtectedToday,
        missedDaysPending,
        status: row.status,
      });
    }

    const membersByGroup = new Map<string, typeof allGroupMembers>();
    for (const m of allGroupMembers) {
      const list = membersByGroup.get(m.groupId) ?? [];
      list.push(m);
      membersByGroup.set(m.groupId, list);
    }

    const groups: GroupStreakDTO[] = [];
    for (const g of activeGroupDocs) {
      const mRows = membersByGroup.get(g._id) ?? [];
      const gCheckins = groupCheckinMap.get(g._id);
      const members = mRows
        .map((m) => {
          const user = userMap.get(m.userId);
          if (!user) return null;
          const checkedInAt = gCheckins?.get(m.userId) ?? null;
          return {
            user,
            checkedInToday: Boolean(checkedInAt),
            checkedInAt,
            role: m.role,
          };
        })
        .filter((m): m is NonNullable<typeof m> => m !== null);

      const checkedInTodayCount = members.filter((m) => m.checkedInToday).length;
      const myCheckedInToday = members.some((m) => m.user.id === viewerId && m.checkedInToday);
      const gap = g.lastCompletedDay ? computeDayGap(g.lastCompletedDay, dayKey) : 0;
      const freezeProtectedToday = Boolean(
        g.frozenUntilDay && computeDayGap(g.frozenUntilDay, dayKey) <= 0
      );
      const missedDaysPending = g.currentDays > 0 && gap > 1 && !freezeProtectedToday ? gap - 1 : 0;
      groups.push({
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
        freezeProtectedToday,
        missedDaysPending,
        status: g.status,
      });
    }

    const invitations = pendingInvites.map((inv) => ({
      id: inv._id,
      invitationType: inv.invitationType,
      senderId: inv.senderId,
      groupId: inv.groupId,
      status: inv.status,
      createdAt: inv.createdAt,
      sender: userMap.get(inv.senderId) ?? null,
    }));

    res.json({ friends, couples, groups, invitations });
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
    if (type !== 'FRIEND' && type !== 'COUPLE' && type !== 'GROUP') {
      res.status(400).json({ error: 'Invalid streak type.' });
      return;
    }

    try {
      const outcome = await performStreakCheckIn({
        userId: req.auth!.userId,
        type,
        streakId: String(req.params.id),
        timezone: req.auth!.timezone,
      });
      res.json(outcome);
    } catch (err: unknown) {
      const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 500;
      if (status < 500) {
        res.status(status).json({ error: (err as Error).message });
        return;
      }
      throw err;
    }
  })
);

router.post(
  '/streaks/:type/:id/freeze',
  requireAuth,
  requireActiveAccount,
  rateLimit(20, 60_000),
  asyncHandler(async (req, res) => {
    const type = String(req.params.type).toUpperCase();
    if (type !== 'FRIEND' && type !== 'COUPLE' && type !== 'GROUP') {
      res.status(400).json({ error: 'Invalid streak type.' });
      return;
    }

    try {
      const outcome = await applyManualStreakFreeze({
        userId: req.auth!.userId,
        type,
        streakId: String(req.params.id),
        timezone: req.auth!.timezone,
      });
      res.json(outcome);
    } catch (err: unknown) {
      const status =
        typeof (err as { status?: number })?.status === 'number'
          ? (err as { status: number }).status
          : 500;
      if (status < 500) {
        res.status(status).json({ error: (err as Error).message });
        return;
      }
      throw err;
    }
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
    const recipient = await db.users.findOne({ _id: parsed.data.recipientId, status: 'ACTIVE' });
    if (!recipient) {
      res.status(404).json({ error: 'Recipient user not found.' });
      return;
    }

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
      dispatchNotification({
        userId: parsed.data.recipientId,
        category: 'STREAK',
        type: 'STREAK_INVITE',
        actorId: senderId,
        title: `${req.auth!.displayName} invited you to a ${parsed.data.invitationType.toLowerCase()} streak`,
        body: 'Accept the invitation to begin together.',
        invitationId: invId,
        invitationType: parsed.data.invitationType,
        targetRoute: '/connections',
        createdAt: nowIso,
      }),
    ]);

    res.status(201).json({ invitationId: invId });
  })
);

router.post(
  '/streaks/invitations/:id/respond',
  requireAuth,
  asyncHandler(async (req, res) => {
    const invId = String(req.params.id);
    const action = req.body?.action === 'ACCEPT' ? 'ACCEPT' : 'DECLINE';
    const viewerId = req.auth!.userId;

    try {
      const result = await respondToStreakInvitation({
        invitationId: invId,
        recipientUserId: viewerId,
        action,
      });
      res.json({ status: result.status });
    } catch (err: unknown) {
      const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 500;
      if (status < 500) {
        res.status(status).json({ error: (err as Error).message });
        return;
      }
      throw err;
    }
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
      await dispatchNotificationsBatch(
        pendingMembers.map((m) => ({
          userId: m.userId,
          category: 'STREAK',
          type: 'GROUP_REMINDER',
          actorId: req.auth!.userId,
          title: `Reminder from ${group.name}`,
          body: `${req.auth!.displayName} nudged you to check in today!`,
          targetRoute: `/streak/group/${groupId}`,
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
    const cacheKey = `npost:leaderboard:${category}:${period}`;

    let entries: LeaderboardEntryDTO[] = [];

    if (category === 'couple') {
      const rows = await cacheGetOrSet(cacheKey, 45, async () => {
        const coupleDocs = await db.couple_streaks
          .find({ status: 'ACTIVE' })
          .sort({ currentDays: -1 })
          .limit(20)
          .toArray();
        const uids = coupleDocs.flatMap((r) => [r.userAId, r.userBId]);
        const userMap = await getPublicUserSummariesBatch(uids);
        return coupleDocs
          .map((r) => {
            const userA = userMap.get(r.userAId);
            const userB = userMap.get(r.userBId);
            if (!userA || !userB) return null;
            return {
              userA,
              userB,
              userAId: r.userAId,
              userBId: r.userBId,
              streakDays: period === 'all_time' ? r.longestDays : r.currentDays,
            };
          })
          .filter((item): item is NonNullable<typeof item> => item !== null)
          .sort((a, b) => b.streakDays - a.streakDays)
          .slice(0, 10);
      });

      entries = rows.map((r, idx) => {
        const isCurrentUser = r.userAId === viewerId || r.userBId === viewerId;
        const primaryUser = r.userAId === viewerId ? r.userB : r.userAId === r.userBId ? r.userA : r.userB;
        const label = isCurrentUser
          ? `You × ${primaryUser.displayName.split(' ')[0]}`
          : `${r.userA.displayName.split(' ')[0]} × ${r.userB.displayName.split(' ')[0]}`;
        return {
          rank: idx + 1,
          delta: 0,
          user: primaryUser,
          label,
          streakDays: r.streakDays,
          isCurrentUser,
        };
      });
    } else if (category === 'group') {
      const base = await cacheGetOrSet(cacheKey, 45, async () => {
        const groups = await db.group_streaks
          .find({ status: 'ACTIVE' })
          .sort({ currentDays: -1 })
          .limit(12)
          .toArray();
        const ownerMap = await getPublicUserSummariesBatch(groups.map((g) => g.ownerId));
        return groups
          .map((g) => {
            const owner = ownerMap.get(g.ownerId);
            if (!owner) return null;
            return {
              ownerId: g.ownerId,
              user: owner,
              label: g.name,
              streakDays: period === 'all_time' ? g.longestDays : g.currentDays,
            };
          })
          .filter((item): item is NonNullable<typeof item> => item !== null);
      });

      entries = base.map((g, idx) => ({
        rank: idx + 1,
        delta: 0,
        user: g.user,
        label: g.label,
        streakDays: g.streakDays,
        isCurrentUser: g.ownerId === viewerId,
      }));
    } else {
      const base = await cacheGetOrSet(cacheKey, 45, async () => {
        const users = await db.users
          .find(
            { status: 'ACTIVE' },
            { projection: { _id: 1, currentStreakDays: 1, totalStreakDays: 1 } }
          )
          .sort({ currentStreakDays: -1, totalStreakDays: -1 })
          .limit(12)
          .toArray();
        const summaryMap = await getPublicUserSummariesBatch(users.map((u) => u._id));
        return users
          .map((u) => {
            const summary = summaryMap.get(u._id);
            if (!summary) return null;
            return {
              userId: u._id,
              user: summary,
              streakDays: period === 'all_time' ? u.totalStreakDays : u.currentStreakDays,
            };
          })
          .filter((item): item is NonNullable<typeof item> => item !== null);
      });

      entries = base.map((u, idx) => ({
        rank: idx + 1,
        delta: 0,
        user: u.user,
        label: u.userId === viewerId ? 'You' : u.user.displayName,
        streakDays: u.streakDays,
        isCurrentUser: u.userId === viewerId,
      }));
    }

    res.json({ entries, category, period });
  })
);

export default router;
