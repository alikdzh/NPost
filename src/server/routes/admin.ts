import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  executeAdminDatabaseWipe,
  getCollections,
  getDatabaseStatsSnapshot,
} from '../db/database';
import { escapeMongoRegex } from '../db/config';
import { canAssignRole, DEFAULT_ROLE_PERMISSIONS } from '../core/rbac';
import { computeAdminStreakSync, getLocalDayKey } from '../core/streakRules';
import {
  CONFIG_DEFINITIONS,
  CORE_SEEDED_SETTING_KEYS,
  getDefaultPlatformConfig,
  getRuntimeEnvSummary,
  invalidatePlatformConfigCache,
  resolvePlatformConfig,
  validateConfigUpdates,
} from '../core/platformConfig';
import { cacheDelByPrefix } from '../core/cache';
import { getPerformanceSnapshot } from '../core/perfMetrics';
import { invalidateUserSummaryCache } from '../db/queries';
import {
  asyncHandler,
  requireAuth,
  requireElevatedStaff,
  requirePermission,
} from '../middleware/auth';
import { ALL_PERMISSIONS, PermissionKey, RoleName } from '../../shared/types';
import { dispatchNotification, dispatchNotificationsBatch } from '../core/notifications';
import { realtimeHub } from '../ws';

const router = Router();

router.use(requireAuth, requireElevatedStaff);

function requireDeveloperOnly(req: Request, res: Response, next: NextFunction): void {
  if (!req.auth || req.auth.role !== 'DEVELOPER') {
    res.status(403).json({
      error: 'Restricted: Developer role required to access this configuration.',
    });
    return;
  }
  next();
}

async function recordAudit(params: {
  actorId: string;
  actorRole: RoleName;
  action: string;
  targetEntity: string;
  targetId: string;
  previousState?: unknown;
  newState?: unknown;
  reason: string;
  ip?: string;
}) {
  const db = await getCollections();
  await db.admin_audit_logs.insertOne({
    _id: `aud_${crypto.randomUUID().slice(0, 12)}`,
    actorId: params.actorId,
    actorRole: params.actorRole,
    action: params.action,
    targetEntity: params.targetEntity,
    targetId: params.targetId,
    previousState: params.previousState ?? null,
    newState: params.newState ?? null,
    reason: params.reason,
    requestIp: params.ip ?? null,
    createdAt: new Date().toISOString(),
  });
}

router.get(
  '/dashboard',
  requirePermission('analytics.view'),
  asyncHandler(async (_req, res) => {
    const db = await getCollections();
    const nowIso = new Date().toISOString();

    const [
      totalUsers,
      activeUsers,
      totalPosts,
      totalComments,
      totalLikes,
      friendStreaks,
      coupleStreaks,
      groupStreaks,
      allWallets,
      giftTransactions,
      activeSubs,
      pendingReports,
      audits,
    ] = await Promise.all([
      db.users.countDocuments(),
      db.users.countDocuments({ status: 'ACTIVE' }),
      db.posts.countDocuments(),
      db.comments.countDocuments(),
      db.post_likes.countDocuments(),
      db.friend_streaks.countDocuments(),
      db.couple_streaks.countDocuments(),
      db.group_streaks.countDocuments({ status: 'ACTIVE' }),
      db.wallets.find().toArray(),
      db.gift_transactions.countDocuments(),
      db.premium_subscriptions.find({ status: 'ACTIVE', expiresAt: { $gt: nowIso } }).toArray(),
      db.reports.countDocuments({ status: 'PENDING' }),
      db.admin_audit_logs.find().sort({ createdAt: -1 }).limit(8).toArray(),
    ]);

    const coinsCirculation = allWallets.reduce((sum, w) => sum + w.balance, 0);
    const premiumSubscribers = new Set(activeSubs.map((s) => s.userId)).size;

    const actorIds = Array.from(new Set(audits.map((a) => a.actorId)));
    const actors =
      actorIds.length > 0 ? await db.users.find({ _id: { $in: actorIds } }).toArray() : [];
    const actorMap = new Map(actors.map((u) => [u._id, u]));

    const recentAudits = audits.map((l) => {
      const actor = actorMap.get(l.actorId);
      return {
        id: l._id,
        actorRole: l.actorRole,
        action: l.action,
        targetEntity: l.targetEntity,
        reason: l.reason,
        created_at: l.createdAt,
        actorUsername: actor?.username ?? 'system',
        actorName: actor?.displayName ?? 'System',
      };
    });

    const now = new Date();
    const dayKeys: { dayKey: string; label: string }[] = [];
    const weekdayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    for (let i = 6; i >= 0; i -= 1) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
      dayKeys.push({
        dayKey: d.toISOString().slice(0, 10),
        label: weekdayLabels[d.getUTCDay()],
      });
    }
    const startIso = `${dayKeys[0].dayKey}T00:00:00.000Z`;
    const [recentUsers, recentPosts, recentCheckins] = await Promise.all([
      db.users.find({ createdAt: { $gte: startIso } }).toArray(),
      db.posts.find({ createdAt: { $gte: startIso } }).toArray(),
      db.streak_checkins.find({ createdAt: { $gte: startIso } }).toArray(),
    ]);

    const usersByDay = new Map<string, number>();
    for (const u of recentUsers) {
      const k = u.createdAt.slice(0, 10);
      usersByDay.set(k, (usersByDay.get(k) ?? 0) + 1);
    }
    const postsByDay = new Map<string, number>();
    for (const p of recentPosts) {
      const k = p.createdAt.slice(0, 10);
      postsByDay.set(k, (postsByDay.get(k) ?? 0) + 1);
    }
    const checkinsByDay = new Map<string, number>();
    for (const c of recentCheckins) {
      const k = (c.dayKey || c.createdAt).slice(0, 10);
      checkinsByDay.set(k, (checkinsByDay.get(k) ?? 0) + 1);
    }

    const activitySeries = dayKeys.map(({ dayKey, label }) => ({
      day: label,
      users: usersByDay.get(dayKey) ?? 0,
      posts: postsByDay.get(dayKey) ?? 0,
      checkins: checkinsByDay.get(dayKey) ?? 0,
    }));

    res.json({
      metrics: {
        totalUsers,
        dailyActiveUsers: activeUsers,
        weeklyActiveUsers: totalUsers,
        monthlyActiveUsers: totalUsers,
        totalPosts,
        postsToday: totalPosts,
        totalComments,
        totalLikes,
        activeFriendStreaks: friendStreaks,
        activeCoupleStreaks: coupleStreaks,
        activeGroupStreaks: groupStreaks,
        totalCoinsInCirculation: coinsCirculation,
        giftTransactions,
        premiumSubscribers,
        pendingReports,
      },
      recentAudits,
      activitySeries,
    });
  })
);

router.get(
  '/performance',
  requirePermission('analytics.view'),
  asyncHandler(async (_req, res) => {
    res.json(getPerformanceSnapshot());
  })
);

router.get(
  '/users',
  requirePermission('users.view'),
  asyncHandler(async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 80);
    const db = await getCollections();
    const nowIso = new Date().toISOString();

    const filter: Record<string, unknown> = {};
    if (q) {
      const safe = escapeMongoRegex(q);
      filter.$or = [
        { username: { $regex: safe, $options: 'i' } },
        { displayName: { $regex: safe, $options: 'i' } },
        { telegramId: { $regex: safe, $options: 'i' } },
      ];
    }

    const [users, wallets, activeSubs] = await Promise.all([
      db.users.find(filter).sort({ createdAt: -1 }).toArray(),
      db.wallets.find().toArray(),
      db.premium_subscriptions.find({ status: 'ACTIVE', expiresAt: { $gt: nowIso } }).toArray(),
    ]);

    const walletMap = new Map(wallets.map((w) => [w.userId, w.balance]));
    const premiumUsers = new Set(activeSubs.map((s) => s.userId));

    res.json({
      users: users.map((u) => ({
        id: u._id,
        telegramId: u.telegramId,
        username: u.username,
        displayName: u.displayName,
        avatarInitials: u.avatarInitials,
        avatarColor: u.avatarColor,
        role: u.role,
        status: u.status,
        telegramVerified: u.telegramVerified ? 1 : 0,
        currentStreakDays: u.currentStreakDays,
        createdAt: u.createdAt,
        coinBalance: walletMap.get(u._id) ?? 0,
        isPremium: premiumUsers.has(u._id) ? 1 : 0,
      })),
    });
  })
);

const statusUpdateSchema = z.object({
  status: z.enum(['ACTIVE', 'SUSPENDED', 'BANNED']),
  reason: z.string().trim().min(3).max(200),
});

router.patch(
  '/users/:id/status',
  requirePermission('users.ban'),
  asyncHandler(async (req, res) => {
    const targetId = String(req.params.id);
    const parsed = statusUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid status and audit reason are required.' });
      return;
    }

    const db = await getCollections();
    const target = await db.users.findOne({ _id: targetId });
    if (!target) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    if (target.role === 'DEVELOPER' && req.auth!.role !== 'DEVELOPER') {
      res.status(403).json({ error: 'Only DEVELOPER can change status of a DEVELOPER account.' });
      return;
    }

    await db.users.updateOne({ _id: targetId }, { $set: { status: parsed.data.status } });
    if (parsed.data.status === 'BANNED') {
      await db.sessions.updateMany({ userId: targetId }, { $set: { revoked: true } });
    }

    await recordAudit({
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: `USER_${parsed.data.status}`,
      targetEntity: 'USER',
      targetId,
      previousState: { status: target.status },
      newState: { status: parsed.data.status },
      reason: parsed.data.reason,
      ip: req.ip,
    });

    await invalidateUserSummaryCache(targetId);

    res.json({ ok: true, status: parsed.data.status });
  })
);

const roleUpdateSchema = z.object({
  role: z.enum(['USER', 'SUPPORT', 'MODERATOR', 'ADMIN', 'DEVELOPER']),
  reason: z.string().trim().min(3).max(200),
  developerConfirmationCode: z.string().optional(),
});

router.patch(
  '/users/:id/role',
  requireAuth,
  asyncHandler(async (req, res) => {
    const targetId = String(req.params.id);
    const parsed = roleUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Role and audit reason are required.' });
      return;
    }

    const db = await getCollections();
    const target = await db.users.findOne({ _id: targetId });
    if (!target) {
      res.status(404).json({ error: 'Target user not found.' });
      return;
    }

    const check = canAssignRole({
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      actorPermissions: req.auth!.permissions,
      targetUserId: targetId,
      targetCurrentRole: target.role,
      newRole: parsed.data.role,
      developerConfirmationCode: parsed.data.developerConfirmationCode,
      expectedDeveloperConfirmation:
        parsed.data.role === 'DEVELOPER' || target.role === 'DEVELOPER'
          ? 'CONFIRM-DEVELOPER'
          : undefined,
    });

    if (!check.allowed) {
      res.status(403).json({ error: check.reason });
      return;
    }

    await db.users.updateOne({ _id: targetId }, { $set: { role: parsed.data.role } });
    await recordAudit({
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: 'ROLE_CHANGE',
      targetEntity: 'USER_ROLE',
      targetId,
      previousState: { role: target.role },
      newState: { role: parsed.data.role },
      reason: parsed.data.reason,
      ip: req.ip,
    });

    await invalidateUserSummaryCache(targetId);

    res.json({ ok: true, role: parsed.data.role });
  })
);

router.get(
  '/posts',
  requirePermission('posts.moderate'),
  asyncHandler(async (_req, res) => {
    const db = await getCollections();
    const posts = await db.posts.find().sort({ createdAt: -1 }).limit(60).toArray();
    const authorIds = Array.from(new Set(posts.map((p) => p.authorId)));
    const authors =
      authorIds.length > 0 ? await db.users.find({ _id: { $in: authorIds } }).toArray() : [];
    const authorMap = new Map(authors.map((a) => [a._id, a]));

    res.json({
      posts: posts.map((p) => {
        const a = authorMap.get(p.authorId);
        return {
          id: p._id,
          content: p.content,
          moderationStatus: p.moderationStatus,
          moderationReason: p.moderationReason,
          viewsCount: p.viewsCount,
          createdAt: p.createdAt,
          isAnonymous: Boolean(p.isAnonymous),
          authorId: p.authorId,
          username: a?.username ?? 'unknown',
          displayName: a?.displayName ?? 'Unknown',
          authorTelegramId: a?.telegramId ?? '',
          authorRole: a?.role ?? 'USER',
        };
      }),
    });
  })
);

const moderateSchema = z.object({
  status: z.enum(['VISIBLE', 'HIDDEN', 'REMOVED']),
  reason: z.string().trim().min(3).max(200),
});

router.patch(
  '/posts/:id/moderate',
  requirePermission('posts.moderate'),
  asyncHandler(async (req, res) => {
    const postId = String(req.params.id);
    const parsed = moderateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid moderation status and reason required.' });
      return;
    }

    const db = await getCollections();
    const existing = await db.posts.findOne({ _id: postId });
    if (!existing) {
      res.status(404).json({ error: 'Post not found.' });
      return;
    }

    await db.posts.updateOne(
      { _id: postId },
      { $set: { moderationStatus: parsed.data.status, moderationReason: parsed.data.reason } }
    );

    await recordAudit({
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: `POST_${parsed.data.status}`,
      targetEntity: 'POST',
      targetId: postId,
      previousState: { moderationStatus: existing.moderationStatus },
      newState: { moderationStatus: parsed.data.status },
      reason: parsed.data.reason,
      ip: req.ip,
    });

    res.json({ ok: true });
  })
);

router.get(
  '/reports',
  requirePermission('reports.manage'),
  asyncHandler(async (_req, res) => {
    const db = await getCollections();
    const reports = await db.reports.find().sort({ createdAt: -1 }).limit(50).toArray();
    const sorted = [...reports].sort((a, b) => {
      if (a.status === 'PENDING' && b.status !== 'PENDING') return -1;
      if (a.status !== 'PENDING' && b.status === 'PENDING') return 1;
      return b.createdAt.localeCompare(a.createdAt);
    });

    const reporterIds = Array.from(new Set(sorted.map((r) => r.reporterId)));
    const reporters =
      reporterIds.length > 0 ? await db.users.find({ _id: { $in: reporterIds } }).toArray() : [];
    const repMap = new Map(reporters.map((u) => [u._id, u]));

    res.json({
      reports: sorted.map((r) => {
        const rep = repMap.get(r.reporterId);
        return {
          id: r._id,
          reporter_id: r.reporterId,
          target_type: r.targetType,
          target_id: r.targetId,
          reason: r.reason,
          status: r.status,
          reviewed_by: r.reviewedBy,
          resolution_note: r.resolutionNote,
          created_at: r.createdAt,
          resolved_at: r.resolvedAt,
          reporterUsername: rep?.username ?? 'user',
          reporterName: rep?.displayName ?? 'User',
        };
      }),
    });
  })
);

router.patch(
  '/reports/:id/resolve',
  requirePermission('reports.manage'),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const status = req.body?.status === 'DISMISSED' ? 'DISMISSED' : 'RESOLVED';
    const note = String(req.body?.note || 'Reviewed by moderation team').slice(0, 200);
    const db = await getCollections();

    await db.reports.updateOne(
      { _id: id },
      {
        $set: {
          status,
          reviewedBy: req.auth!.userId,
          resolutionNote: note,
          resolvedAt: new Date().toISOString(),
        },
      }
    );

    await recordAudit({
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: `REPORT_${status}`,
      targetEntity: 'REPORT',
      targetId: id,
      newState: { status, note },
      reason: note,
      ip: req.ip,
    });
    res.json({ ok: true });
  })
);

router.get(
  '/streaks',
  requirePermission('streaks.manage'),
  asyncHandler(async (_req, res) => {
    const db = await getCollections();
    const [friendDocs, coupleDocs, groupDocs, users, members] = await Promise.all([
      db.friend_streaks.find().toArray(),
      db.couple_streaks.find().toArray(),
      db.group_streaks.find().toArray(),
      db.users.find().toArray(),
      db.group_members.find().toArray(),
    ]);

    const userObjMap = new Map(users.map((u) => [u._id, u]));
    const memberCountMap = new Map<string, number>();
    for (const m of members) {
      memberCountMap.set(m.groupId, (memberCountMap.get(m.groupId) ?? 0) + 1);
    }

    res.json({
      friends: friendDocs.map((fs) => {
        const ua = userObjMap.get(fs.userAId);
        const ub = userObjMap.get(fs.userBId);
        return {
          id: fs._id,
          user_a_id: fs.userAId,
          user_b_id: fs.userBId,
          current_days: fs.currentDays,
          longest_days: fs.longestDays,
          last_completed_day: fs.lastCompletedDay,
          status: fs.status,
          userA: ua?.username ?? fs.userAId,
          userB: ub?.username ?? fs.userBId,
          userADisplayName: ua?.displayName ?? fs.userAId,
          userBDisplayName: ub?.displayName ?? fs.userBId,
          userATelegramId: ua?.telegramId ?? '',
          userBTelegramId: ub?.telegramId ?? '',
        };
      }),
      couples: coupleDocs.map((cs) => {
        const ua = userObjMap.get(cs.userAId);
        const ub = userObjMap.get(cs.userBId);
        return {
          id: cs._id,
          user_a_id: cs.userAId,
          user_b_id: cs.userBId,
          current_days: cs.currentDays,
          longest_days: cs.longestDays,
          last_completed_day: cs.lastCompletedDay,
          status: cs.status,
          userA: ua?.username ?? cs.userAId,
          userB: ub?.username ?? cs.userBId,
          userADisplayName: ua?.displayName ?? cs.userAId,
          userBDisplayName: ub?.displayName ?? cs.userBId,
          userATelegramId: ua?.telegramId ?? '',
          userBTelegramId: ub?.telegramId ?? '',
        };
      }),
      groups: groupDocs.map((gs) => ({
        id: gs._id,
        name: gs.name,
        description: gs.description,
        owner_id: gs.ownerId,
        visibility: gs.visibility,
        min_members_per_day: gs.minMembersPerDay,
        current_days: gs.currentDays,
        longest_days: gs.longestDays,
        status: gs.status,
        ownerUsername: userObjMap.get(gs.ownerId)?.username ?? gs.ownerId,
        memberCount: memberCountMap.get(gs._id) ?? 0,
      })),
    });
  })
);

const setPairStreakSchema = z.object({
  streakType: z.enum(['FRIEND', 'COUPLE']),
  userAIdentifier: z.string().trim().min(1, 'User 1 is required.'),
  userBIdentifier: z.string().trim().min(1, 'User 2 is required.'),
  currentDays: z.number().int().min(1).max(10000),
  longestDays: z.number().int().min(1).max(10000).optional(),
  status: z.enum(['ACTIVE', 'FROZEN', 'PENDING', 'BROKEN']).optional().default('ACTIVE'),
  markCompletedToday: z.boolean().optional().default(false),
  reason: z.string().trim().min(3).max(200),
});

async function resolveUserByIdentifier(identifier: string) {
  const db = await getCollections();
  const raw = identifier.trim();
  const normalizedHandle = raw.replace(/^@+/, '').toLowerCase();
  return db.users.findOne({
    $or: [{ _id: raw }, { username: normalizedHandle }, { telegramId: raw }],
  });
}

router.post(
  '/streaks/pair',
  requirePermission('streaks.manage'),
  asyncHandler(async (req, res) => {
    const parsed = setPairStreakSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid streak payload.' });
      return;
    }

    const [userA, userB] = await Promise.all([
      resolveUserByIdentifier(parsed.data.userAIdentifier),
      resolveUserByIdentifier(parsed.data.userBIdentifier),
    ]);

    if (!userA) {
      res.status(404).json({ error: `User "${parsed.data.userAIdentifier}" not found.` });
      return;
    }
    if (!userB) {
      res.status(404).json({ error: `User "${parsed.data.userBIdentifier}" not found.` });
      return;
    }
    if (userA._id === userB._id) {
      res.status(400).json({ error: 'User 1 and User 2 must be different accounts.' });
      return;
    }

    const db = await getCollections();
    const { streakType, markCompletedToday, reason } = parsed.data;
    const todayDayKey = getLocalDayKey(new Date(), req.auth!.timezone || 'UTC');
    const nowIso = new Date().toISOString();

    const pairQuery = {
      $or: [
        { userAId: userA._id, userBId: userB._id },
        { userAId: userB._id, userBId: userA._id },
      ],
    };

    const existingFriend = streakType === 'FRIEND' ? await db.friend_streaks.findOne(pairQuery) : null;
    const existingCouple = streakType === 'COUPLE' ? await db.couple_streaks.findOne(pairQuery) : null;
    const existing = existingFriend ?? existingCouple;

    const sync = computeAdminStreakSync({
      requestedCurrentDays: parsed.data.currentDays,
      requestedLongestDays: parsed.data.longestDays,
      existingLongestDays: existing?.longestDays,
      markCompletedToday,
      todayDayKey,
      userACurrentStreak: userA.currentStreakDays,
      userALongestStreak: userA.longestStreakDays,
      userBCurrentStreak: userB.currentStreakDays,
      userBLongestStreak: userB.longestStreakDays,
    });

    let streakId = existing?._id ?? '';
    if (streakType === 'FRIEND') {
      const friendStatus: 'ACTIVE' | 'FROZEN' | 'BROKEN' =
        parsed.data.status === 'FROZEN' || parsed.data.status === 'BROKEN'
          ? parsed.data.status
          : 'ACTIVE';
      if (existingFriend) {
        await db.friend_streaks.updateOne(
          { _id: existingFriend._id },
          {
            $set: {
              currentDays: sync.currentDays,
              longestDays: sync.longestDays,
              lastCompletedDay: sync.lastCompletedDay,
              status: friendStatus,
            },
          }
        );
      } else {
        streakId = `fs_${crypto.randomUUID().slice(0, 8)}`;
        await db.friend_streaks.insertOne({
          _id: streakId,
          userAId: userA._id,
          userBId: userB._id,
          currentDays: sync.currentDays,
          longestDays: sync.longestDays,
          lastCompletedDay: sync.lastCompletedDay,
          status: friendStatus,
          createdAt: nowIso,
        });
      }
    } else {
      const coupleStatus: 'ACTIVE' | 'PENDING' | 'BROKEN' =
        parsed.data.status === 'PENDING' || parsed.data.status === 'BROKEN'
          ? parsed.data.status
          : 'ACTIVE';
      if (existingCouple) {
        await db.couple_streaks.updateOne(
          { _id: existingCouple._id },
          {
            $set: {
              currentDays: sync.currentDays,
              longestDays: sync.longestDays,
              lastCompletedDay: sync.lastCompletedDay,
              status: coupleStatus,
            },
          }
        );
      } else {
        streakId = `cs_${crypto.randomUUID().slice(0, 8)}`;
        await db.couple_streaks.insertOne({
          _id: streakId,
          userAId: userA._id,
          userBId: userB._id,
          currentDays: sync.currentDays,
          longestDays: sync.longestDays,
          lastCompletedDay: sync.lastCompletedDay,
          status: coupleStatus,
          createdAt: nowIso,
        });
      }
    }

    if (markCompletedToday) {
      for (const uid of [userA._id, userB._id]) {
        const checkinId = `${streakType}__${streakId}__${uid}__${todayDayKey}`;
        await db.streak_checkins.updateOne(
          { _id: checkinId },
          {
            $setOnInsert: {
              _id: checkinId,
              streakType,
              streakId,
              userId: uid,
              dayKey: todayDayKey,
              createdAt: nowIso,
            },
          },
          { upsert: true }
        );
      }
    } else {
      await db.streak_checkins.deleteMany({
        streakType,
        streakId,
        dayKey: todayDayKey,
      });
    }

    await Promise.all([
      db.users.updateOne(
        { _id: userA._id },
        {
          $set: {
            currentStreakDays: sync.userANextCurrent,
            longestStreakDays: sync.userANextLongest,
          },
          $max: { totalStreakDays: sync.currentDays },
        }
      ),
      db.users.updateOne(
        { _id: userB._id },
        {
          $set: {
            currentStreakDays: sync.userBNextCurrent,
            longestStreakDays: sync.userBNextLongest,
          },
          $max: { totalStreakDays: sync.currentDays },
        }
      ),
      recordAudit({
        actorId: req.auth!.userId,
        actorRole: req.auth!.role,
        action: existing ? 'ADMIN_STREAK_UPDATED' : 'ADMIN_STREAK_CREATED',
        targetEntity: `${streakType}_STREAK`,
        targetId: streakId,
        previousState: existing
          ? { currentDays: existing.currentDays, longestDays: existing.longestDays, status: existing.status }
          : null,
        newState: {
          userA: userA.username,
          userB: userB.username,
          currentDays: sync.currentDays,
          longestDays: sync.longestDays,
          markCompletedToday,
        },
        reason,
        ip: req.ip,
      }),
    ]);

    const targetRoute =
      streakType === 'COUPLE' ? `/streak/couple/${streakId}` : `/streak/friend/${streakId}`;
    await dispatchNotificationsBatch([
      {
        userId: userA._id,
        category: 'STREAK',
        type: 'STREAK_ADMIN_SET',
        actorId: req.auth!.userId,
        title: `${streakType === 'COUPLE' ? 'Couple' : 'Friend'} Streak with @${userB.username} set to ${sync.currentDays} days`,
        body: reason,
        targetRoute,
        createdAt: nowIso,
      },
      {
        userId: userB._id,
        category: 'STREAK',
        type: 'STREAK_ADMIN_SET',
        actorId: req.auth!.userId,
        title: `${streakType === 'COUPLE' ? 'Couple' : 'Friend'} Streak with @${userA.username} set to ${sync.currentDays} days`,
        body: reason,
        targetRoute,
        createdAt: nowIso,
      },
    ]);

    realtimeHub.broadcast({
      type: 'STREAK_UPDATED',
      payload: { type: streakType, streakId, newDays: sync.currentDays },
    });

    await Promise.all([
      invalidateUserSummaryCache(userA._id),
      invalidateUserSummaryCache(userB._id),
      cacheDelByPrefix('npost:leaderboard:'),
    ]);

    res.status(existing ? 200 : 201).json({
      ok: true,
      created: !existing,
      streakId,
      streakType,
      currentDays: sync.currentDays,
      longestDays: sync.longestDays,
    });
  })
);

const streakAdjustSchema = z.object({
  currentDays: z.number().int().min(0).max(10000),
  longestDays: z.number().int().min(0).max(10000).optional(),
  status: z.enum(['ACTIVE', 'FROZEN', 'PENDING', 'BROKEN', 'SUSPENDED']).optional(),
  reason: z.string().trim().min(3).max(200),
});

router.patch(
  '/streaks/:type/:id/adjust',
  requirePermission('streaks.manage'),
  asyncHandler(async (req, res) => {
    const type = String(req.params.type).toUpperCase();
    const id = String(req.params.id);
    const parsed = streakAdjustSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid day count and mandatory reason required.' });
      return;
    }

    const db = await getCollections();
    const col =
      type === 'FRIEND'
        ? db.friend_streaks
        : type === 'COUPLE'
          ? db.couple_streaks
          : type === 'GROUP'
            ? db.group_streaks
            : null;
    if (!col) {
      res.status(400).json({ error: 'Invalid streak type.' });
      return;
    }

    const row = await col.findOne({ _id: id });
    if (!row) {
      res.status(404).json({ error: 'Streak record not found.' });
      return;
    }

    const nextLongest = Math.max(
      parsed.data.currentDays,
      row.longestDays,
      parsed.data.longestDays ?? 0
    );
    const setFields: Record<string, unknown> = {
      currentDays: parsed.data.currentDays,
      longestDays: nextLongest,
    };
    if (parsed.data.status) {
      setFields.status = parsed.data.status;
    }

    await col.updateOne({ _id: id }, { $set: setFields });

    await recordAudit({
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: 'STREAK_MANUAL_CORRECTION',
      targetEntity: `${type}_STREAK`,
      targetId: id,
      previousState: { currentDays: row.currentDays, longestDays: row.longestDays, status: row.status },
      newState: { currentDays: parsed.data.currentDays, longestDays: nextLongest, status: parsed.data.status ?? row.status },
      reason: parsed.data.reason,
      ip: req.ip,
    });

    realtimeHub.broadcast({
      type: 'STREAK_UPDATED',
      payload: { type, streakId: id, newDays: parsed.data.currentDays },
    });

    await cacheDelByPrefix('npost:leaderboard:');

    res.json({ ok: true });
  })
);

router.patch(
  '/groups/:id/status',
  requirePermission('groups.manage'),
  asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const status = req.body?.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE';
    const reason = String(req.body?.reason || 'Administrative group action').slice(0, 200);
    const db = await getCollections();

    await db.group_streaks.updateOne({ _id: id }, { $set: { status } });
    await recordAudit({
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: `GROUP_${status}`,
      targetEntity: 'GROUP_STREAK',
      targetId: id,
      newState: { status },
      reason,
      ip: req.ip,
    });
    res.json({ ok: true });
  })
);

router.get(
  '/economy',
  requirePermission('wallet.view'),
  asyncHandler(async (_req, res) => {
    const db = await getCollections();
    const [gifts, transactions, subscriptions, users] = await Promise.all([
      db.gifts.find().sort({ coinPrice: 1 }).toArray(),
      db.wallet_transactions.find().sort({ createdAt: -1 }).limit(60).toArray(),
      db.premium_subscriptions.find().sort({ startedAt: -1 }).limit(40).toArray(),
      db.users.find().toArray(),
    ]);
    const userMap = new Map(users.map((u) => [u._id, u]));

    res.json({
      gifts: gifts.map((g) => ({
        id: g._id,
        slug: g.slug,
        name: g.name,
        icon: g.icon,
        description: g.description,
        coin_price: g.coinPrice,
        category: g.category,
        enabled: g.enabled ? 1 : 0,
      })),
      transactions: transactions.map((t) => ({
        id: t._id,
        user_id: t.userId,
        type: t.type,
        amount: t.amount,
        title: t.title,
        subtitle: t.subtitle,
        created_at: t.createdAt,
        username: userMap.get(t.userId)?.username ?? t.userId,
      })),
      subscriptions: subscriptions.map((s) => {
        const u = userMap.get(s.userId);
        return {
          id: s._id,
          user_id: s.userId,
          plan: s.plan,
          status: s.status,
          auto_renew: s.autoRenew ? 1 : 0,
          accent_theme: s.accentTheme,
          started_at: s.startedAt,
          expires_at: s.expiresAt,
          username: u?.username ?? s.userId,
          displayName: u?.displayName ?? s.userId,
        };
      }),
    });
  })
);

const walletAdjustSchema = z.object({
  userId: z.string().trim().min(1, 'User ID, @username, or Telegram ID is required.'),
  delta: z.number().int().min(-1_000_000).max(1_000_000).refine((v) => v !== 0, 'Amount cannot be 0'),
  reason: z.string().trim().min(3).max(200),
});

router.post(
  '/wallet/adjust',
  requirePermission('wallet.adjust'),
  asyncHandler(async (req, res) => {
    const parsed = walletAdjustSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid coin adjustment.' });
      return;
    }

    const db = await getCollections();
    const rawTarget = parsed.data.userId.trim();
    const normalizedHandle = rawTarget.replace(/^@+/, '').toLowerCase();

    const targetUser = await db.users.findOne({
      $or: [
        { _id: rawTarget },
        { username: normalizedHandle },
        { telegramId: rawTarget },
      ],
    });
    if (!targetUser) {
      res.status(404).json({ error: `User "${rawTarget}" not found.` });
      return;
    }

    const nowIso = new Date().toISOString();
    let wallet = await db.wallets.findOne({ _id: targetUser._id });
    if (!wallet) {
      wallet = {
        _id: targetUser._id,
        userId: targetUser._id,
        balance: 0,
        totalEarned: 0,
        totalSpent: 0,
        updatedAt: nowIso,
      };
      await db.wallets.insertOne(wallet);
    }

    if (parsed.data.delta < 0) {
      const absDelta = Math.abs(parsed.data.delta);
      const upd = await db.wallets.updateOne(
        { _id: targetUser._id, balance: { $gte: absDelta } },
        { $inc: { balance: parsed.data.delta, totalSpent: absDelta }, $set: { updatedAt: nowIso } }
      );
      if (upd.modifiedCount === 0) {
        res.status(400).json({ error: 'Adjustment would result in a negative coin balance.' });
        return;
      }
    } else {
      await db.wallets.updateOne(
        { _id: targetUser._id },
        { $inc: { balance: parsed.data.delta, totalEarned: parsed.data.delta }, $set: { updatedAt: nowIso } }
      );
    }

    const nextBalance = wallet.balance + parsed.data.delta;
    await Promise.all([
      db.wallet_transactions.insertOne({
        _id: `wtx_${crypto.randomUUID().slice(0, 10)}`,
        userId: targetUser._id,
        type: 'ADMIN_ADJUSTMENT',
        amount: parsed.data.delta,
        title: parsed.data.delta > 0 ? 'Admin Coin Top-Up' : 'Official NPost Adjustment',
        subtitle: parsed.data.reason,
        createdAt: nowIso,
      }),
      dispatchNotification({
        userId: targetUser._id,
        category: 'SYSTEM',
        type: 'COIN_TOPUP',
        actorId: req.auth!.userId,
        title:
          parsed.data.delta > 0
            ? `You received +${parsed.data.delta.toLocaleString()} NPost Coins`
            : `Wallet adjusted (${parsed.data.delta.toLocaleString()} Coins)`,
        body: parsed.data.reason,
        targetRoute: '/wallet',
        createdAt: nowIso,
      }),
    ]);

    await recordAudit({
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: parsed.data.delta > 0 ? 'WALLET_TOPUP' : 'WALLET_ADJUSTMENT',
      targetEntity: 'WALLET',
      targetId: targetUser._id,
      previousState: { balance: wallet.balance, username: targetUser.username },
      newState: { balance: nextBalance, delta: parsed.data.delta, username: targetUser.username },
      reason: parsed.data.reason,
      ip: req.ip,
    });

    res.json({
      ok: true,
      targetUser: {
        id: targetUser._id,
        username: targetUser.username,
        displayName: targetUser.displayName,
      },
      previousBalance: wallet.balance,
      newBalance: nextBalance,
    });
  })
);

const upsertGiftSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(2).max(30),
  icon: z.enum(['flame', 'heart', 'star', 'trophy']).default('star'),
  description: z.string().trim().min(4).max(120),
  coinPrice: z.number().int().min(10).max(50000),
  category: z.enum(['FEATURED', 'STANDARD', 'PREMIUM']).default('STANDARD'),
  enabled: z.boolean().default(true),
});

router.post(
  '/gifts',
  requirePermission('gifts.manage'),
  asyncHandler(async (req, res) => {
    const parsed = upsertGiftSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid gift definition.' });
      return;
    }
    const db = await getCollections();
    const id = parsed.data.id || `g_${crypto.randomUUID().slice(0, 8)}`;
    const slug = parsed.data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');

    await db.gifts.updateOne(
      { _id: id },
      {
        $set: {
          name: parsed.data.name,
          icon: parsed.data.icon,
          description: parsed.data.description,
          coinPrice: parsed.data.coinPrice,
          category: parsed.data.category,
          enabled: parsed.data.enabled,
        },
        $setOnInsert: { _id: id, slug },
      },
      { upsert: true }
    );

    await recordAudit({
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: 'GIFT_UPSERT',
      targetEntity: 'GIFT',
      targetId: id,
      newState: parsed.data,
      reason: 'Gift catalog updated',
      ip: req.ip,
    });

    res.json({ ok: true, id });
  })
);

router.get(
  '/announcements',
  requirePermission('announcements.manage'),
  asyncHandler(async (_req, res) => {
    const db = await getCollections();
    const [rows, users] = await Promise.all([
      db.announcements.find().sort({ createdAt: -1 }).toArray(),
      db.users.find().toArray(),
    ]);
    const userMap = new Map(users.map((u) => [u._id, u.username]));

    res.json({
      announcements: rows.map((a) => ({
        id: a._id,
        title: a.title,
        body: a.body,
        target_segment: a.targetSegment,
        created_by: a.createdBy,
        delivered_count: a.deliveredCount,
        status: a.status,
        created_at: a.createdAt,
        authorUsername: userMap.get(a.createdBy) ?? a.createdBy,
      })),
    });
  })
);

const announcementSchema = z.object({
  title: z.string().trim().min(3).max(80),
  body: z.string().trim().min(5).max(300),
  targetSegment: z.enum(['ALL', 'PREMIUM', 'STAFF']).default('ALL'),
  confirmBroadcast: z.literal(true),
});

router.post(
  '/announcements',
  requirePermission('announcements.manage'),
  asyncHandler(async (req, res) => {
    const parsed = announcementSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Title, body, and explicit broadcast confirmation required.' });
      return;
    }

    const db = await getCollections();
    let targetUserIds: string[] = [];

    if (parsed.data.targetSegment === 'STAFF') {
      const staff = await db.users.find({ role: { $ne: 'USER' }, status: 'ACTIVE' }).toArray();
      targetUserIds = staff.map((u) => u._id);
    } else if (parsed.data.targetSegment === 'PREMIUM') {
      const subs = await db.premium_subscriptions.find({ status: 'ACTIVE' }).toArray();
      targetUserIds = Array.from(new Set(subs.map((s) => s.userId)));
    } else {
      const activeUsers = await db.users.find({ status: 'ACTIVE' }).toArray();
      targetUserIds = activeUsers.map((u) => u._id);
    }

    const annId = `ann_${crypto.randomUUID().slice(0, 10)}`;
    const nowIso = new Date().toISOString();

    await db.announcements.insertOne({
      _id: annId,
      title: parsed.data.title,
      body: parsed.data.body,
      targetSegment: parsed.data.targetSegment,
      createdBy: req.auth!.userId,
      deliveredCount: targetUserIds.length,
      status: 'PUBLISHED',
      createdAt: nowIso,
    });

    if (targetUserIds.length > 0) {
      await dispatchNotificationsBatch(
        targetUserIds.map((uid) => ({
          userId: uid,
          category: 'SYSTEM',
          type: 'ANNOUNCEMENT',
          actorId: req.auth!.userId,
          title: parsed.data.title,
          body: parsed.data.body,
          targetRoute: '/notifications',
          createdAt: nowIso,
        }))
      );
    }

    await recordAudit({
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: 'ANNOUNCEMENT_PUBLISHED',
      targetEntity: 'ANNOUNCEMENT',
      targetId: annId,
      newState: { segment: parsed.data.targetSegment, deliveredCount: targetUserIds.length },
      reason: parsed.data.title,
      ip: req.ip,
    });

    res.status(201).json({ ok: true, id: annId, deliveredCount: targetUserIds.length });
  })
);

router.get(
  '/roles',
  requirePermission('roles.manage'),
  asyncHandler(async (_req, res) => {
    const db = await getCollections();
    const docs = await db.role_permissions.find().toArray();

    const byRole: Record<RoleName, PermissionKey[]> = {
      USER: [],
      SUPPORT: [],
      MODERATOR: [],
      ADMIN: [],
      DEVELOPER: [...ALL_PERMISSIONS],
    };

    for (const d of docs) {
      if (d.role !== 'DEVELOPER') {
        byRole[d.role] = [...d.permissions];
      }
    }

    res.json({
      allPermissions: ALL_PERMISSIONS,
      rolePermissions: byRole,
      defaults: DEFAULT_ROLE_PERMISSIONS,
    });
  })
);

const rolePermSchema = z.object({
  role: z.enum(['SUPPORT', 'MODERATOR', 'ADMIN']),
  permissions: z.array(z.enum(ALL_PERMISSIONS)),
  reason: z.string().trim().min(3).max(200),
});

router.put(
  '/roles/permissions',
  requirePermission('permissions.manage'),
  asyncHandler(async (req, res) => {
    const parsed = rolePermSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid role permissions payload.' });
      return;
    }

    const db = await getCollections();
    await db.role_permissions.updateOne(
      { _id: parsed.data.role },
      { $set: { role: parsed.data.role, permissions: parsed.data.permissions } },
      { upsert: true }
    );

    await recordAudit({
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: 'ROLE_PERMISSIONS_UPDATED',
      targetEntity: 'ROLE',
      targetId: parsed.data.role,
      newState: { permissions: parsed.data.permissions },
      reason: parsed.data.reason,
      ip: req.ip,
    });

    res.json({ ok: true });
  })
);

router.get(
  '/audit-logs',
  requirePermission('audit_logs.view'),
  asyncHandler(async (_req, res) => {
    const db = await getCollections();
    const logs = await db.admin_audit_logs.find().sort({ createdAt: -1 }).limit(100).toArray();
    const actorIds = Array.from(new Set(logs.map((l) => l.actorId)));
    const actors =
      actorIds.length > 0 ? await db.users.find({ _id: { $in: actorIds } }).toArray() : [];
    const actorMap = new Map(actors.map((u) => [u._id, u]));

    res.json({
      logs: logs.map((l) => {
        const actor = actorMap.get(l.actorId);
        return {
          id: l._id,
          actor_id: l.actorId,
          actor_role: l.actorRole,
          action: l.action,
          target_entity: l.targetEntity,
          target_id: l.targetId,
          previous_state: l.previousState ? JSON.stringify(l.previousState) : null,
          new_state: l.newState ? JSON.stringify(l.newState) : null,
          reason: l.reason,
          request_ip: l.requestIp,
          created_at: l.createdAt,
          actorUsername: actor?.username ?? l.actorId,
          actorName: actor?.displayName ?? l.actorId,
        };
      }),
    });
  })
);

router.get(
  '/settings',
  requirePermission('system.configure'),
  asyncHandler(async (_req, res) => {
    const db = await getCollections();
    const rows = await db.platform_settings.find().toArray();
    res.json({
      settings: rows.map((r) => ({
        key: r.key,
        value: r.value,
        updatedAt: r.updatedAt,
      })),
    });
  })
);

router.put(
  '/settings',
  requirePermission('system.configure'),
  asyncHandler(async (req, res) => {
    const key = String(req.body?.key || '').trim();
    const value = String(req.body?.value || '').trim();
    if (!key) {
      res.status(400).json({ error: 'Setting key is required.' });
      return;
    }
    const db = await getCollections();
    const nowIso = new Date().toISOString();
    await db.platform_settings.updateOne(
      { _id: key },
      { $set: { key, value, updatedBy: req.auth!.userId, updatedAt: nowIso } },
      { upsert: true }
    );

    await recordAudit({
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: 'PLATFORM_SETTING_UPDATED',
      targetEntity: 'SETTING',
      targetId: key,
      newState: { value },
      reason: `Updated ${key}`,
      ip: req.ip,
    });
    await invalidatePlatformConfigCache();

    res.json({ ok: true });
  })
);

router.get(
  '/database/stats',
  requirePermission('system.configure'),
  asyncHandler(async (_req, res) => {
    const stats = await getDatabaseStatsSnapshot();
    res.json(stats);
  })
);

const databaseWipeSchema = z.object({
  confirmation: z.literal('WIPE-ALL-DATA'),
  scope: z.enum(['active', 'all_cluster_dbs']).default('all_cluster_dbs'),
  resetCatalogs: z.boolean().default(false),
});

router.post(
  '/database/wipe',
  requirePermission('system.configure'),
  asyncHandler(async (req, res) => {
    const parsed = databaseWipeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Type WIPE-ALL-DATA to confirm database wipe.' });
      return;
    }

    const result = await executeAdminDatabaseWipe({
      scope: parsed.data.scope,
      resetCatalogs: parsed.data.resetCatalogs,
    });

    res.json({
      ok: true,
      wipedDatabases: result.wipedDatabases,
      stats: result.stats,
    });
  })
);

router.get(
  '/developer/config',
  requireDeveloperOnly,
  asyncHandler(async (_req, res) => {
    const db = await getCollections();
    const rows = await db.platform_settings.find().toArray();
    const values = resolvePlatformConfig(rows);
    const defaults = getDefaultPlatformConfig();
    const rowMap = new Map(rows.map((r) => [r.key, r]));

    const updatedMeta: Record<
      string,
      { updatedAt: string | null; updatedBy: string | null; isOverridden: boolean }
    > = {};
    for (const def of CONFIG_DEFINITIONS) {
      const row = rowMap.get(def.key);
      updatedMeta[def.key] = {
        updatedAt: row?.updatedAt ?? null,
        updatedBy: row?.updatedBy ?? null,
        isOverridden: values[def.key] !== defaults[def.key],
      };
    }

    res.json({
      definitions: CONFIG_DEFINITIONS,
      values,
      updatedMeta,
      runtime: getRuntimeEnvSummary(),
    });
  })
);

const developerConfigUpdateSchema = z.object({
  updates: z.record(z.string(), z.unknown()),
  reason: z.string().trim().max(200).optional(),
});

router.put(
  '/developer/config',
  requireDeveloperOnly,
  asyncHandler(async (req, res) => {
    const parsed = developerConfigUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid configuration payload.' });
      return;
    }

    const validated = validateConfigUpdates(parsed.data.updates);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const db = await getCollections();
    const existingRows = await db.platform_settings.find().toArray();
    const prevSnapshot = resolvePlatformConfig(existingRows);
    const nowIso = new Date().toISOString();

    for (const entry of validated.entries) {
      await db.platform_settings.updateOne(
        { _id: entry.key },
        {
          $set: {
            key: entry.key,
            value: entry.serializedValue,
            updatedBy: req.auth!.userId,
            updatedAt: nowIso,
          },
        },
        { upsert: true }
      );
    }

    const freshRows = await db.platform_settings.find().toArray();
    const nextSnapshot = resolvePlatformConfig(freshRows);
    const changedKeys = validated.entries.map((e) => e.key);

    await recordAudit({
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: 'DEVELOPER_CONFIG_UPDATED',
      targetEntity: 'DEVELOPER_CONFIG',
      targetId: changedKeys.join(',').slice(0, 100),
      previousState: Object.fromEntries(changedKeys.map((k) => [k, prevSnapshot[k]])),
      newState: Object.fromEntries(changedKeys.map((k) => [k, nextSnapshot[k]])),
      reason: parsed.data.reason || `Updated ${changedKeys.length} developer config setting(s)`,
      ip: req.ip,
    });

    const defaults = getDefaultPlatformConfig();
    const rowMap = new Map(freshRows.map((r) => [r.key, r]));
    const updatedMeta: Record<
      string,
      { updatedAt: string | null; updatedBy: string | null; isOverridden: boolean }
    > = {};
    for (const def of CONFIG_DEFINITIONS) {
      const row = rowMap.get(def.key);
      updatedMeta[def.key] = {
        updatedAt: row?.updatedAt ?? null,
        updatedBy: row?.updatedBy ?? null,
        isOverridden: nextSnapshot[def.key] !== defaults[def.key],
      };
    }

    await invalidatePlatformConfigCache();
    res.json({
      ok: true,
      definitions: CONFIG_DEFINITIONS,
      values: nextSnapshot,
      updatedMeta,
      runtime: getRuntimeEnvSummary(),
    });
  })
);

router.post(
  '/developer/config/reset',
  requireDeveloperOnly,
  asyncHandler(async (req, res) => {
    const db = await getCollections();
    const existingRows = await db.platform_settings.find().toArray();
    const prevSnapshot = resolvePlatformConfig(existingRows);
    const defaults = getDefaultPlatformConfig();
    const nowIso = new Date().toISOString();

    const nonCoreKeys = CONFIG_DEFINITIONS.map((d) => d.key).filter(
      (k) => !CORE_SEEDED_SETTING_KEYS.has(k)
    );
    if (nonCoreKeys.length > 0) {
      await db.platform_settings.deleteMany({ _id: { $in: nonCoreKeys } });
    }

    for (const coreKey of CORE_SEEDED_SETTING_KEYS) {
      const defVal = defaults[coreKey as keyof typeof defaults];
      await db.platform_settings.updateOne(
        { _id: coreKey },
        {
          $set: {
            key: coreKey,
            value: String(defVal),
            updatedBy: req.auth!.userId,
            updatedAt: nowIso,
          },
        },
        { upsert: true }
      );
    }

    const freshRows = await db.platform_settings.find().toArray();
    const nextSnapshot = resolvePlatformConfig(freshRows);

    await recordAudit({
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: 'DEVELOPER_CONFIG_RESET',
      targetEntity: 'DEVELOPER_CONFIG',
      targetId: 'all',
      previousState: prevSnapshot,
      newState: nextSnapshot,
      reason: 'Reset developer configuration to defaults',
      ip: req.ip,
    });

    const rowMap = new Map(freshRows.map((r) => [r.key, r]));
    const updatedMeta: Record<
      string,
      { updatedAt: string | null; updatedBy: string | null; isOverridden: boolean }
    > = {};
    for (const def of CONFIG_DEFINITIONS) {
      const row = rowMap.get(def.key);
      updatedMeta[def.key] = {
        updatedAt: row?.updatedAt ?? null,
        updatedBy: row?.updatedBy ?? null,
        isOverridden: nextSnapshot[def.key] !== defaults[def.key],
      };
    }

    await Promise.all([
      invalidatePlatformConfigCache(),
      invalidateUserSummaryCache(),
      cacheDelByPrefix('npost:leaderboard:'),
    ]);

    res.json({
      ok: true,
      definitions: CONFIG_DEFINITIONS,
      values: nextSnapshot,
      updatedMeta,
      runtime: getRuntimeEnvSummary(),
    });
  })
);

export default router;
