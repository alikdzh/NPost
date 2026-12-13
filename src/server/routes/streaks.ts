import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getDb, withTransaction } from '../db/database';
import { getPublicUserSummary } from '../db/queries';
import {
  evaluateGroupCheckIn,
  evaluatePairCheckIn,
  getLocalDayKey,
  getNextMilestone,
} from '../core/streakRules';
import { rateLimit, requireActiveAccount, requireAuth } from '../middleware/auth';
import { realtimeHub } from '../ws';
import type {
  CoupleStreakDTO,
  FriendStreakDTO,
  GroupStreakDTO,
  LeaderboardEntryDTO,
} from '../../shared/types';

const router = Router();

function buildFriendStreakDTO(streakId: string, viewerId: string, dayKey: string): FriendStreakDTO | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM friend_streaks WHERE id = ?').get(streakId) as
    | {
        id: string;
        user_a_id: string;
        user_b_id: string;
        current_days: number;
        longest_days: number;
        last_completed_day: string | null;
        status: 'ACTIVE' | 'FROZEN' | 'BROKEN';
      }
    | undefined;
  if (!row) return null;

  const partnerId = row.user_a_id === viewerId ? row.user_b_id : row.user_a_id;
  const partner = getPublicUserSummary(partnerId);
  if (!partner) return null;

  const myChecked = !!(
    db
      .prepare(
        "SELECT 1 FROM streak_checkins WHERE streak_type = 'FRIEND' AND streak_id = ? AND user_id = ? AND day_key = ?"
      )
      .get(row.id, viewerId, dayKey)
  );
  const partnerChecked = !!(
    db
      .prepare(
        "SELECT 1 FROM streak_checkins WHERE streak_type = 'FRIEND' AND streak_id = ? AND user_id = ? AND day_key = ?"
      )
      .get(row.id, partnerId, dayKey)
  );

  const milestone = getNextMilestone(row.current_days);
  const history = Array.from({ length: 14 }, (_, idx) => idx < Math.min(14, row.current_days));

  return {
    id: row.id,
    kind: 'FRIEND',
    partner,
    currentDays: row.current_days,
    longestDays: row.longest_days,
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

function buildCoupleStreakDTO(streakId: string, viewerId: string, dayKey: string): CoupleStreakDTO | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM couple_streaks WHERE id = ?').get(streakId) as
    | {
        id: string;
        user_a_id: string;
        user_b_id: string;
        current_days: number;
        longest_days: number;
        last_completed_day: string | null;
        status: 'ACTIVE' | 'PENDING' | 'BROKEN';
      }
    | undefined;
  if (!row) return null;

  const partnerId = row.user_a_id === viewerId ? row.user_b_id : row.user_a_id;
  const partner = getPublicUserSummary(partnerId);
  if (!partner) return null;

  const myChecked = !!(
    db
      .prepare(
        "SELECT 1 FROM streak_checkins WHERE streak_type = 'COUPLE' AND streak_id = ? AND user_id = ? AND day_key = ?"
      )
      .get(row.id, viewerId, dayKey)
  );
  const partnerChecked = !!(
    db
      .prepare(
        "SELECT 1 FROM streak_checkins WHERE streak_type = 'COUPLE' AND streak_id = ? AND user_id = ? AND day_key = ?"
      )
      .get(row.id, partnerId, dayKey)
  );

  const targets = [30, 60, 90, 120];
  let foundCurrent = false;
  const milestones = targets.map((target) => {
    if (row.current_days >= target) {
      return { target, state: 'UNLOCKED' as const };
    }
    if (!foundCurrent) {
      foundCurrent = true;
      return { target, state: 'IN_PROGRESS' as const };
    }
    return { target, state: 'NEXT_UP' as const };
  });

  const next = getNextMilestone(row.current_days);
  return {
    id: row.id,
    kind: 'COUPLE',
    partner,
    currentDays: row.current_days,
    longestDays: row.longest_days,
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

function buildGroupStreakDTO(groupId: string, viewerId: string, dayKey: string): GroupStreakDTO | null {
  const db = getDb();
  const g = db.prepare('SELECT * FROM group_streaks WHERE id = ?').get(groupId) as
    | {
        id: string;
        name: string;
        description: string;
        visibility: 'PUBLIC' | 'INVITE_ONLY';
        min_members_per_day: number;
        current_days: number;
        telegram_chat_id: string | null;
        telegram_chat_title: string | null;
        status: 'ACTIVE' | 'SUSPENDED';
      }
    | undefined;
  if (!g) return null;

  const memberRows = db
    .prepare('SELECT user_id, role FROM group_members WHERE group_id = ?')
    .all(g.id) as { user_id: string; role: 'OWNER' | 'MEMBER' }[];

  const members = memberRows
    .map((m) => {
      const user = getPublicUserSummary(m.user_id);
      if (!user) return null;
      const ci = db
        .prepare(
          "SELECT created_at FROM streak_checkins WHERE streak_type = 'GROUP' AND streak_id = ? AND user_id = ? AND day_key = ?"
        )
        .get(g.id, m.user_id, dayKey) as { created_at: string } | undefined;
      return {
        user,
        checkedInToday: Boolean(ci),
        checkedInAt: ci?.created_at ?? null,
        role: m.role,
      };
    })
    .filter((m): m is NonNullable<typeof m> => m !== null);

  const checkedInTodayCount = members.filter((m) => m.checkedInToday).length;
  const myCheckedInToday = members.some((m) => m.user.id === viewerId && m.checkedInToday);

  return {
    id: g.id,
    kind: 'GROUP',
    name: g.name,
    description: g.description,
    visibility: g.visibility,
    minMembersPerDay: g.min_members_per_day,
    currentDays: g.current_days,
    totalMembers: members.length,
    checkedInTodayCount,
    myCheckedInToday,
    telegramGroupLinked: Boolean(g.telegram_chat_id),
    telegramChatTitle: g.telegram_chat_title,
    members,
    status: g.status,
  };
}

router.get('/connections', requireAuth, (req, res) => {
  const viewerId = req.auth!.userId;
  const dayKey = getLocalDayKey(new Date(), req.auth!.timezone);
  const db = getDb();

  const friendIds = db
    .prepare('SELECT id FROM friend_streaks WHERE user_a_id = ? OR user_b_id = ? ORDER BY current_days DESC')
    .all(viewerId, viewerId) as { id: string }[];
  const coupleIds = db
    .prepare('SELECT id FROM couple_streaks WHERE user_a_id = ? OR user_b_id = ? ORDER BY current_days DESC')
    .all(viewerId, viewerId) as { id: string }[];
  const groupIds = db
    .prepare(
      `SELECT gs.id FROM group_members gm
       JOIN group_streaks gs ON gs.id = gm.group_id
       WHERE gm.user_id = ? AND gs.status = 'ACTIVE'
       ORDER BY gs.current_days DESC`
    )
    .all(viewerId) as { id: string }[];

  const pendingInvites = db
    .prepare(
      `SELECT si.id, si.invitation_type as invitationType, si.sender_id as senderId,
              si.group_id as groupId, si.status, si.created_at as createdAt
       FROM streak_invitations si
       WHERE si.recipient_id = ? AND si.status = 'PENDING'
       ORDER BY si.created_at DESC`
    )
    .all(viewerId) as {
    id: string;
    invitationType: string;
    senderId: string;
    groupId: string | null;
    status: string;
    createdAt: string;
  }[];

  res.json({
    friends: friendIds.map((r) => buildFriendStreakDTO(r.id, viewerId, dayKey)).filter(Boolean),
    couples: coupleIds.map((r) => buildCoupleStreakDTO(r.id, viewerId, dayKey)).filter(Boolean),
    groups: groupIds.map((r) => buildGroupStreakDTO(r.id, viewerId, dayKey)).filter(Boolean),
    invitations: pendingInvites.map((inv) => ({
      ...inv,
      sender: getPublicUserSummary(inv.senderId),
    })),
  });
});

router.get('/streaks/friends/:id', requireAuth, (req, res) => {
  const dayKey = getLocalDayKey(new Date(), req.auth!.timezone);
  const streak = buildFriendStreakDTO(String(req.params.id), req.auth!.userId, dayKey);
  if (!streak) {
    res.status(404).json({ error: 'Friend streak not found.' });
    return;
  }
  res.json({ streak });
});

router.get('/streaks/couples/:id', requireAuth, (req, res) => {
  const dayKey = getLocalDayKey(new Date(), req.auth!.timezone);
  const streak = buildCoupleStreakDTO(String(req.params.id), req.auth!.userId, dayKey);
  if (!streak) {
    res.status(404).json({ error: 'Couple streak not found.' });
    return;
  }
  res.json({ streak });
});

router.get('/streaks/groups/:id', requireAuth, (req, res) => {
  const dayKey = getLocalDayKey(new Date(), req.auth!.timezone);
  const group = buildGroupStreakDTO(String(req.params.id), req.auth!.userId, dayKey);
  if (!group) {
    res.status(404).json({ error: 'Group streak not found.' });
    return;
  }
  res.json({ group });
});

router.post('/streaks/:type/:id/check-in', requireAuth, requireActiveAccount, rateLimit(20, 60_000), (req, res) => {
  const type = String(req.params.type).toUpperCase();
  const streakId = String(req.params.id);
  const userId = req.auth!.userId;
  const dayKey = getLocalDayKey(new Date(), req.auth!.timezone);

  if (!['FRIEND', 'COUPLE', 'GROUP'].includes(type)) {
    res.status(400).json({ error: 'Invalid streak type.' });
    return;
  }

  try {
    const outcome = withTransaction((tx) => {
      if (type === 'FRIEND' || type === 'COUPLE') {
        const table = type === 'FRIEND' ? 'friend_streaks' : 'couple_streaks';
        const row = tx.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(streakId) as
          | {
              id: string;
              user_a_id: string;
              user_b_id: string;
              current_days: number;
              longest_days: number;
              last_completed_day: string | null;
            }
          | undefined;
        if (!row || (row.user_a_id !== userId && row.user_b_id !== userId)) {
          throw new Error('NOT_FOUND');
        }

        const actorIsA = row.user_a_id === userId;
        const checkedA = !!(
          tx
            .prepare(
              'SELECT 1 FROM streak_checkins WHERE streak_type = ? AND streak_id = ? AND user_id = ? AND day_key = ?'
            )
            .get(type, streakId, row.user_a_id, dayKey)
        );
        const checkedB = !!(
          tx
            .prepare(
              'SELECT 1 FROM streak_checkins WHERE streak_type = ? AND streak_id = ? AND user_id = ? AND day_key = ?'
            )
            .get(type, streakId, row.user_b_id, dayKey)
        );

        const evalRes = evaluatePairCheckIn({
          currentDays: row.current_days,
          longestDays: row.longest_days,
          lastCompletedDayKey: row.last_completed_day,
          todayDayKey: dayKey,
          userACheckedToday: checkedA,
          userBCheckedToday: checkedB,
          actorIsA,
        });

        if (evalRes.alreadyCheckedIn) {
          return {
            alreadyCheckedIn: true,
            streakAdvanced: false,
            newDays: row.current_days,
            coinsAwarded: 0,
            milestoneUnlocked: null,
          };
        }

        tx.prepare(
          'INSERT INTO streak_checkins (id, streak_type, streak_id, user_id, day_key) VALUES (?, ?, ?, ?, ?)'
        ).run(`ci_${crypto.randomUUID().slice(0, 10)}`, type, streakId, userId, dayKey);

        tx.prepare(
          `UPDATE ${table} SET current_days = ?, longest_days = ?, last_completed_day = ? WHERE id = ?`
        ).run(
          evalRes.newCurrentDays,
          evalRes.newLongestDays,
          evalRes.newLastCompletedDayKey,
          streakId
        );

        if (evalRes.streakAdvanced) {
          for (const uid of [row.user_a_id, row.user_b_id]) {
            tx.prepare(
              `UPDATE users SET current_streak_days = current_streak_days + 1,
                                total_streak_days = total_streak_days + 1,
                                longest_streak_days = MAX(longest_streak_days, current_streak_days + 1)
               WHERE id = ?`
            ).run(uid);
          }
        }

        if (evalRes.coinsAwarded > 0) {
          tx.prepare(
            'UPDATE wallets SET balance = balance + ?, total_earned = total_earned + ?, updated_at = datetime(\'now\') WHERE user_id = ?'
          ).run(evalRes.coinsAwarded, evalRes.coinsAwarded, userId);

          tx.prepare(
            `INSERT INTO wallet_transactions (id, user_id, type, amount, title, subtitle)
             VALUES (?, ?, 'DAILY_CHECKIN', 20, 'Daily check-in reward', 'Today')`
          ).run(`wtx_${crypto.randomUUID().slice(0, 10)}`, userId);

          if (evalRes.milestoneUnlocked) {
            tx.prepare(
              `INSERT INTO wallet_transactions (id, user_id, type, amount, title, subtitle)
               VALUES (?, ?, 'MILESTONE_REWARD', 250, ?, 'Today')`
            ).run(
              `wtx_${crypto.randomUUID().slice(0, 10)}`,
              userId,
              `${evalRes.milestoneUnlocked}-day milestone`
            );
          }
        }

        return {
          alreadyCheckedIn: false,
          streakAdvanced: evalRes.streakAdvanced,
          newDays: evalRes.newCurrentDays,
          nextMilestone: getNextMilestone(evalRes.newCurrentDays).target,
          coinsAwarded: evalRes.coinsAwarded,
          milestoneUnlocked: evalRes.milestoneUnlocked,
        };
      }

      // GROUP check-in
      const group = tx.prepare('SELECT * FROM group_streaks WHERE id = ?').get(streakId) as
        | {
            id: string;
            name: string;
            current_days: number;
            longest_days: number;
            min_members_per_day: number;
            last_completed_day: string | null;
          }
        | undefined;
      if (!group) throw new Error('NOT_FOUND');

      const isMember = tx
        .prepare('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?')
        .get(streakId, userId);
      if (!isMember) throw new Error('FORBIDDEN');

      const already = !!(
        tx
          .prepare(
            "SELECT 1 FROM streak_checkins WHERE streak_type = 'GROUP' AND streak_id = ? AND user_id = ? AND day_key = ?"
          )
          .get(streakId, userId, dayKey)
      );
      const checkedCount = (
        tx
          .prepare(
            "SELECT COUNT(*) as c FROM streak_checkins WHERE streak_type = 'GROUP' AND streak_id = ? AND day_key = ?"
          )
          .get(streakId, dayKey) as { c: number }
      ).c;

      const evalGroup = evaluateGroupCheckIn({
        currentDays: group.current_days,
        lastCompletedDayKey: group.last_completed_day,
        todayDayKey: dayKey,
        checkedMembersTodayCount: checkedCount,
        minMembersPerDay: group.min_members_per_day,
        actorAlreadyCheckedToday: already,
      });

      if (evalGroup.alreadyCheckedIn) {
        return {
          alreadyCheckedIn: true,
          streakAdvanced: false,
          newDays: group.current_days,
          coinsAwarded: 0,
          milestoneUnlocked: null,
        };
      }

      tx.prepare(
        "INSERT INTO streak_checkins (id, streak_type, streak_id, user_id, day_key) VALUES (?, 'GROUP', ?, ?, ?)"
      ).run(`ci_${crypto.randomUUID().slice(0, 10)}`, streakId, userId, dayKey);

      tx.prepare(
        'UPDATE group_streaks SET current_days = ?, longest_days = MAX(longest_days, ?), last_completed_day = ? WHERE id = ?'
      ).run(evalGroup.newCurrentDays, evalGroup.newCurrentDays, evalGroup.newLastCompletedDayKey, streakId);

      tx.prepare(
        'UPDATE wallets SET balance = balance + 20, total_earned = total_earned + 20 WHERE user_id = ?'
      ).run(userId);
      tx.prepare(
        `INSERT INTO wallet_transactions (id, user_id, type, amount, title, subtitle)
         VALUES (?, ?, 'DAILY_CHECKIN', 20, ?, 'Today')`
      ).run(`wtx_${crypto.randomUUID().slice(0, 10)}`, userId, `Group check-in · ${group.name}`);

      return {
        alreadyCheckedIn: false,
        streakAdvanced: evalGroup.streakAdvanced,
        newDays: evalGroup.newCurrentDays,
        coinsAwarded: 20,
        milestoneUnlocked: null,
      };
    });

    realtimeHub.broadcast({ type: 'STREAK_UPDATED', payload: { type, streakId, ...outcome } });
    res.json(outcome);
  } catch (err) {
    if (err instanceof Error && err.message === 'NOT_FOUND') {
      res.status(404).json({ error: 'Streak not found.' });
      return;
    }
    if (err instanceof Error && err.message === 'FORBIDDEN') {
      res.status(403).json({ error: 'You are not a member of this group.' });
      return;
    }
    res.status(500).json({ error: 'Failed to process check-in.' });
  }
});

const inviteSchema = z.object({
  recipientId: z.string().min(1),
  invitationType: z.enum(['FRIEND', 'COUPLE']),
});

router.post('/streaks/invitations', requireAuth, requireActiveAccount, (req, res) => {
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

  const db = getDb();
  const invId = `inv_${crypto.randomUUID().slice(0, 10)}`;
  withTransaction((tx) => {
    tx.prepare(
      'INSERT INTO streak_invitations (id, invitation_type, sender_id, recipient_id, status) VALUES (?, ?, ?, ?, \'PENDING\')'
    ).run(invId, parsed.data.invitationType, senderId, parsed.data.recipientId);

    tx.prepare(
      `INSERT INTO notifications (id, user_id, category, type, actor_id, title, body, invitation_id, invitation_type)
       VALUES (?, ?, 'STREAK', 'STREAK_INVITE', ?, ?, 'Accept the invitation to begin together.', ?, ?)`
    ).run(
      `n_${crypto.randomUUID().slice(0, 10)}`,
      parsed.data.recipientId,
      senderId,
      `${req.auth!.displayName} invited you to a ${parsed.data.invitationType.toLowerCase()} streak`,
      invId,
      parsed.data.invitationType
    );
  });

  realtimeHub.broadcast({ type: 'NOTIFICATION_NEW', payload: { userId: parsed.data.recipientId } });
  res.status(201).json({ invitationId: invId });
});

router.post('/streaks/invitations/:id/respond', requireAuth, (req, res) => {
  const invId = String(req.params.id);
  const action = req.body?.action === 'ACCEPT' ? 'ACCEPTED' : 'DECLINED';
  const viewerId = req.auth!.userId;

  try {
    const result = withTransaction((tx) => {
      const inv = tx
        .prepare("SELECT * FROM streak_invitations WHERE id = ? AND recipient_id = ? AND status = 'PENDING'")
        .get(invId, viewerId) as
        | {
            id: string;
            invitation_type: 'FRIEND' | 'COUPLE' | 'GROUP';
            sender_id: string;
            recipient_id: string;
            group_id: string | null;
          }
        | undefined;
      if (!inv) throw new Error('NOT_FOUND');

      tx.prepare('UPDATE streak_invitations SET status = ? WHERE id = ?').run(action, invId);

      if (action === 'ACCEPTED') {
        if (inv.invitation_type === 'FRIEND') {
          tx.prepare(
            'INSERT OR IGNORE INTO friend_streaks (id, user_a_id, user_b_id, current_days, longest_days) VALUES (?, ?, ?, 1, 1)'
          ).run(`fs_${crypto.randomUUID().slice(0, 8)}`, inv.sender_id, inv.recipient_id);
        } else if (inv.invitation_type === 'COUPLE') {
          tx.prepare(
            'INSERT OR IGNORE INTO couple_streaks (id, user_a_id, user_b_id, current_days, longest_days) VALUES (?, ?, ?, 1, 1)'
          ).run(`cs_${crypto.randomUUID().slice(0, 8)}`, inv.sender_id, inv.recipient_id);
        } else if (inv.invitation_type === 'GROUP' && inv.group_id) {
          tx.prepare(
            "INSERT OR IGNORE INTO group_members (group_id, user_id, role) VALUES (?, ?, 'MEMBER')"
          ).run(inv.group_id, viewerId);
        }
      }

      tx.prepare('UPDATE notifications SET is_read = 1 WHERE invitation_id = ? AND user_id = ?').run(
        invId,
        viewerId
      );
      return { status: action };
    });
    res.json(result);
  } catch (err) {
    if (err instanceof Error && err.message === 'NOT_FOUND') {
      res.status(404).json({ error: 'Invitation not found or already handled.' });
      return;
    }
    res.status(500).json({ error: 'Failed to respond to invitation.' });
  }
});

const createGroupSchema = z.object({
  name: z.string().trim().min(2).max(50),
  description: z.string().trim().max(160).optional().default(''),
  visibility: z.enum(['PUBLIC', 'INVITE_ONLY']).default('PUBLIC'),
  minMembersPerDay: z.number().int().min(2).max(20).default(3),
  invitedUserIds: z.array(z.string()).max(20).optional().default([]),
});

router.post('/streaks/groups', requireAuth, requireActiveAccount, (req, res) => {
  const parsed = createGroupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid group data.' });
    return;
  }

  const groupId = `gs_${crypto.randomUUID().slice(0, 10)}`;
  const ownerId = req.auth!.userId;
  const dayKey = getLocalDayKey(new Date(), req.auth!.timezone);

  withTransaction((tx) => {
    tx.prepare(
      `INSERT INTO group_streaks (id, name, description, owner_id, visibility, min_members_per_day, current_days, longest_days)
       VALUES (?, ?, ?, ?, ?, ?, 1, 1)`
    ).run(
      groupId,
      parsed.data.name,
      parsed.data.description,
      ownerId,
      parsed.data.visibility,
      parsed.data.minMembersPerDay
    );

    tx.prepare("INSERT INTO group_members (group_id, user_id, role) VALUES (?, ?, 'OWNER')").run(
      groupId,
      ownerId
    );
    for (const uid of parsed.data.invitedUserIds) {
      if (uid !== ownerId) {
        tx.prepare(
          "INSERT OR IGNORE INTO group_members (group_id, user_id, role) VALUES (?, ?, 'MEMBER')"
        ).run(groupId, uid);
      }
    }
  });

  const group = buildGroupStreakDTO(groupId, ownerId, dayKey);
  res.status(201).json({ group });
});

router.post('/streaks/groups/:id/notify', requireAuth, (req, res) => {
  const groupId = String(req.params.id);
  const db = getDb();
  const group = db.prepare('SELECT id, name FROM group_streaks WHERE id = ?').get(groupId) as
    | { id: string; name: string }
    | undefined;
  if (!group) {
    res.status(404).json({ error: 'Group not found.' });
    return;
  }
  const dayKey = getLocalDayKey(new Date(), req.auth!.timezone);
  const pendingMembers = db
    .prepare(
      `SELECT gm.user_id FROM group_members gm
       WHERE gm.group_id = ?
         AND gm.user_id != ?
         AND NOT EXISTS (
           SELECT 1 FROM streak_checkins sc
           WHERE sc.streak_type = 'GROUP' AND sc.streak_id = gm.group_id AND sc.user_id = gm.user_id AND sc.day_key = ?
         )`
    )
    .all(groupId, req.auth!.userId, dayKey) as { user_id: string }[];

  for (const m of pendingMembers) {
    db.prepare(
      `INSERT INTO notifications (id, user_id, category, type, actor_id, title, body, target_route)
       VALUES (?, ?, 'STREAK', 'GROUP_REMINDER', ?, ?, ?, ?)`
    ).run(
      `n_${crypto.randomUUID().slice(0, 10)}`,
      m.user_id,
      req.auth!.userId,
      `Reminder from ${group.name}`,
      `${req.auth!.displayName} nudged you to check in today!`,
      `/streak/group/${groupId}`
    );
  }

  res.json({ notifiedCount: pendingMembers.length });
});

router.post('/streaks/groups/:id/leave', requireAuth, (req, res) => {
  const groupId = String(req.params.id);
  const db = getDb();
  db.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').run(
    groupId,
    req.auth!.userId
  );
  res.json({ ok: true });
});

router.get('/leaderboard', requireAuth, (req, res) => {
  const category = String(req.query.category || 'friends').toLowerCase();
  const period = String(req.query.period || 'weekly').toLowerCase();
  const viewerId = req.auth!.userId;
  const db = getDb();

  const periodFactor = period === 'weekly' ? 0.65 : period === 'monthly' ? 0.85 : 1;
  let entries: LeaderboardEntryDTO[] = [];

  if (category === 'couple') {
    const rows = db
      .prepare('SELECT id, user_a_id, user_b_id, current_days FROM couple_streaks ORDER BY current_days DESC')
      .all() as { id: string; user_a_id: string; user_b_id: string; current_days: number }[];
    const users = db
      .prepare('SELECT id, current_streak_days FROM users ORDER BY current_streak_days DESC LIMIT 10')
      .all() as { id: string; current_streak_days: number }[];

    const combined = [
      ...rows.map((r) => {
        const partnerId = r.user_a_id === viewerId ? r.user_b_id : r.user_a_id;
        const user = getPublicUserSummary(partnerId)!;
        return {
          user,
          label: `You × ${user.displayName.split(' ')[0]}`,
          streakDays: Math.max(1, Math.round(r.current_days * periodFactor)),
          isCurrentUser: r.user_a_id === viewerId || r.user_b_id === viewerId,
        };
      }),
      ...users.slice(0, 6).map((u) => {
        const user = getPublicUserSummary(u.id)!;
        return {
          user,
          label: user.displayName,
          streakDays: Math.max(1, Math.round(u.current_streak_days * 0.7 * periodFactor)),
          isCurrentUser: u.id === viewerId,
        };
      }),
    ]
      .sort((a, b) => b.streakDays - a.streakDays)
      .slice(0, 10);

    entries = combined.map((c, idx) => ({
      rank: idx + 1,
      delta: idx % 2 === 0 ? 1 : -1,
      ...c,
    }));
  } else if (category === 'group') {
    const groups = db
      .prepare("SELECT id, name, owner_id, current_days FROM group_streaks WHERE status = 'ACTIVE' ORDER BY current_days DESC")
      .all() as { id: string; name: string; owner_id: string; current_days: number }[];
    entries = groups.map((g, idx) => ({
      rank: idx + 1,
      delta: idx === 0 ? 2 : 1,
      user: getPublicUserSummary(g.owner_id)!,
      label: g.name,
      streakDays: Math.max(1, Math.round(g.current_days * periodFactor)),
      isCurrentUser: g.owner_id === viewerId,
    }));
  } else {
    const users = db
      .prepare("SELECT id, current_streak_days FROM users WHERE status = 'ACTIVE' ORDER BY current_streak_days DESC LIMIT 12")
      .all() as { id: string; current_streak_days: number }[];
    entries = users.map((u, idx) => {
      const summary = getPublicUserSummary(u.id)!;
      const deltas = [0, 1, 0, 2, -1, 1, 3, -1, 0, 1];
      return {
        rank: idx + 1,
        delta: deltas[idx] ?? 0,
        user: summary,
        label: u.id === viewerId ? 'You' : summary.displayName,
        streakDays: Math.max(1, Math.round(u.current_streak_days * periodFactor)),
        isCurrentUser: u.id === viewerId,
      };
    });
  }

  res.json({ entries, category, period });
});

export default router;
