import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getDb, withTransaction } from '../db/database';
import { canAssignRole, DEFAULT_ROLE_PERMISSIONS } from '../core/rbac';
import {
  requireAuth,
  requireElevatedStaff,
  requirePermission,
} from '../middleware/auth';
import { ALL_PERMISSIONS, PermissionKey, RoleName } from '../../shared/types';

const router = Router();

router.use(requireAuth, requireElevatedStaff);

function recordAudit(params: {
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
  const db = getDb();
  db.prepare(
    `INSERT INTO admin_audit_logs (
      id, actor_id, actor_role, action, target_entity, target_id,
      previous_state, new_state, reason, request_ip
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    `aud_${crypto.randomUUID().slice(0, 12)}`,
    params.actorId,
    params.actorRole,
    params.action,
    params.targetEntity,
    params.targetId,
    params.previousState === undefined ? null : JSON.stringify(params.previousState),
    params.newState === undefined ? null : JSON.stringify(params.newState),
    params.reason,
    params.ip ?? null
  );
}

router.get('/dashboard', requirePermission('analytics.view'), (_req, res) => {
  const db = getDb();
  const totalUsers = (db.prepare('SELECT COUNT(*) as c FROM users').get() as { c: number }).c;
  const activeUsers = (
    db.prepare("SELECT COUNT(*) as c FROM users WHERE status = 'ACTIVE'").get() as { c: number }
  ).c;
  const totalPosts = (db.prepare('SELECT COUNT(*) as c FROM posts').get() as { c: number }).c;
  const totalComments = (db.prepare('SELECT COUNT(*) as c FROM comments').get() as { c: number }).c;
  const totalLikes = (db.prepare('SELECT COUNT(*) as c FROM post_likes').get() as { c: number }).c;
  const friendStreaks = (
    db.prepare('SELECT COUNT(*) as c FROM friend_streaks').get() as { c: number }
  ).c;
  const coupleStreaks = (
    db.prepare('SELECT COUNT(*) as c FROM couple_streaks').get() as { c: number }
  ).c;
  const groupStreaks = (
    db.prepare("SELECT COUNT(*) as c FROM group_streaks WHERE status = 'ACTIVE'").get() as {
      c: number;
    }
  ).c;
  const coinsCirculation = (
    db.prepare('SELECT COALESCE(SUM(balance), 0) as s FROM wallets').get() as { s: number }
  ).s;
  const giftTransactions = (
    db.prepare('SELECT COUNT(*) as c FROM gift_transactions').get() as { c: number }
  ).c;
  const premiumSubscribers = (
    db
      .prepare(
        "SELECT COUNT(DISTINCT user_id) as c FROM premium_subscriptions WHERE status = 'ACTIVE' AND expires_at > datetime('now')"
      )
      .get() as { c: number }
  ).c;
  const pendingReports = (
    db.prepare("SELECT COUNT(*) as c FROM reports WHERE status = 'PENDING'").get() as { c: number }
  ).c;

  const recentAudits = db
    .prepare(
      `SELECT l.id, l.actor_role as actorRole, l.action, l.target_entity as targetEntity,
              l.reason, l.created_at as created_at,
              u.username as actorUsername, u.display_name as actorName
       FROM admin_audit_logs l
       JOIN users u ON u.id = l.actor_id
       ORDER BY l.created_at DESC LIMIT 8`
    )
    .all();

  const activitySeries = [
    { day: 'Mon', users: Math.max(4, totalUsers - 3), posts: 12, checkins: 19 },
    { day: 'Tue', users: Math.max(5, totalUsers - 2), posts: 15, checkins: 24 },
    { day: 'Wed', users: Math.max(5, totalUsers - 2), posts: 18, checkins: 28 },
    { day: 'Thu', users: Math.max(6, totalUsers - 1), posts: 21, checkins: 31 },
    { day: 'Fri', users: Math.max(6, totalUsers - 1), posts: 24, checkins: 34 },
    { day: 'Sat', users: totalUsers, posts: Math.max(20, totalPosts * 4), checkins: 38 },
    { day: 'Sun', users: totalUsers, posts: Math.max(22, totalPosts * 5), checkins: 42 },
  ];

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
});

router.get('/users', requirePermission('users.view'), (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT u.id, u.telegram_id as telegramId, u.username, u.display_name as displayName,
              u.avatar_initials as avatarInitials, u.avatar_color as avatarColor,
              u.role, u.status, u.telegram_verified as telegramVerified,
              u.current_streak_days as currentStreakDays, u.created_at as createdAt,
              COALESCE(w.balance, 0) as coinBalance,
              EXISTS(
                SELECT 1 FROM premium_subscriptions ps
                WHERE ps.user_id = u.id AND ps.status = 'ACTIVE' AND ps.expires_at > datetime('now')
              ) as isPremium
       FROM users u
       LEFT JOIN wallets w ON w.user_id = u.id
       WHERE (? = '' OR lower(u.username) LIKE ? OR lower(u.display_name) LIKE ? OR u.telegram_id LIKE ?)
       ORDER BY u.created_at DESC`
    )
    .all(q, `%${q}%`, `%${q}%`, `%${q}%`);
  res.json({ users: rows });
});

const statusUpdateSchema = z.object({
  status: z.enum(['ACTIVE', 'SUSPENDED', 'BANNED']),
  reason: z.string().trim().min(3).max(200),
});

router.patch('/users/:id/status', requirePermission('users.ban'), (req, res) => {
  const targetId = String(req.params.id);
  const parsed = statusUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid status and audit reason are required.' });
    return;
  }

  const db = getDb();
  const target = db.prepare('SELECT id, role, status FROM users WHERE id = ?').get(targetId) as
    | { id: string; role: RoleName; status: string }
    | undefined;
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  if (target.role === 'DEVELOPER' && req.auth!.role !== 'DEVELOPER') {
    res.status(403).json({ error: 'Only DEVELOPER can change status of a DEVELOPER account.' });
    return;
  }

  db.prepare('UPDATE users SET status = ? WHERE id = ?').run(parsed.data.status, targetId);
  if (parsed.data.status === 'BANNED') {
    db.prepare('UPDATE sessions SET revoked = 1 WHERE user_id = ?').run(targetId);
  }

  recordAudit({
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

  res.json({ ok: true, status: parsed.data.status });
});

const roleUpdateSchema = z.object({
  role: z.enum(['USER', 'SUPPORT', 'MODERATOR', 'ADMIN', 'DEVELOPER']),
  reason: z.string().trim().min(3).max(200),
  developerConfirmationCode: z.string().optional(),
});

router.patch('/users/:id/role', requireAuth, (req, res) => {
  const targetId = String(req.params.id);
  const parsed = roleUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Role and audit reason are required.' });
    return;
  }

  const db = getDb();
  const target = db.prepare('SELECT id, role FROM users WHERE id = ?').get(targetId) as
    | { id: string; role: RoleName }
    | undefined;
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

  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(parsed.data.role, targetId);
  recordAudit({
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

  res.json({ ok: true, role: parsed.data.role });
});

router.get('/posts', requirePermission('posts.moderate'), (_req, res) => {
  const db = getDb();
  const posts = db
    .prepare(
      `SELECT p.id, p.content, p.moderation_status as moderationStatus, p.moderation_reason as moderationReason,
              p.views_count as viewsCount, p.created_at as createdAt,
              u.username, u.display_name as displayName, u.role as authorRole
       FROM posts p JOIN users u ON u.id = p.author_id
       ORDER BY p.created_at DESC LIMIT 60`
    )
    .all();
  res.json({ posts });
});

const moderateSchema = z.object({
  status: z.enum(['VISIBLE', 'HIDDEN', 'REMOVED']),
  reason: z.string().trim().min(3).max(200),
});

router.patch('/posts/:id/moderate', requirePermission('posts.moderate'), (req, res) => {
  const postId = String(req.params.id);
  const parsed = moderateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid moderation status and reason required.' });
    return;
  }

  const db = getDb();
  const existing = db.prepare('SELECT moderation_status FROM posts WHERE id = ?').get(postId) as
    | { moderation_status: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Post not found.' });
    return;
  }

  db.prepare('UPDATE posts SET moderation_status = ?, moderation_reason = ? WHERE id = ?').run(
    parsed.data.status,
    parsed.data.reason,
    postId
  );

  recordAudit({
    actorId: req.auth!.userId,
    actorRole: req.auth!.role,
    action: `POST_${parsed.data.status}`,
    targetEntity: 'POST',
    targetId: postId,
    previousState: { moderationStatus: existing.moderation_status },
    newState: { moderationStatus: parsed.data.status },
    reason: parsed.data.reason,
    ip: req.ip,
  });

  res.json({ ok: true });
});

router.get('/reports', requirePermission('reports.manage'), (_req, res) => {
  const db = getDb();
  const reports = db
    .prepare(
      `SELECT r.*, u.username as reporterUsername, u.display_name as reporterName
       FROM reports r JOIN users u ON u.id = r.reporter_id
       ORDER BY CASE r.status WHEN 'PENDING' THEN 0 ELSE 1 END, r.created_at DESC LIMIT 50`
    )
    .all();
  res.json({ reports });
});

router.patch('/reports/:id/resolve', requirePermission('reports.manage'), (req, res) => {
  const id = String(req.params.id);
  const status = req.body?.status === 'DISMISSED' ? 'DISMISSED' : 'RESOLVED';
  const note = String(req.body?.note || 'Reviewed by moderation team').slice(0, 200);
  const db = getDb();
  db.prepare(
    "UPDATE reports SET status = ?, reviewed_by = ?, resolution_note = ?, resolved_at = datetime('now') WHERE id = ?"
  ).run(status, req.auth!.userId, note, id);

  recordAudit({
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
});

router.get('/streaks', requirePermission('streaks.manage'), (_req, res) => {
  const db = getDb();
  const friends = db
    .prepare(
      `SELECT fs.*, ua.username as userA, ub.username as userB
       FROM friend_streaks fs
       JOIN users ua ON ua.id = fs.user_a_id
       JOIN users ub ON ub.id = fs.user_b_id`
    )
    .all();
  const couples = db
    .prepare(
      `SELECT cs.*, ua.username as userA, ub.username as userB
       FROM couple_streaks cs
       JOIN users ua ON ua.id = cs.user_a_id
       JOIN users ub ON ub.id = cs.user_b_id`
    )
    .all();
  const groups = db
    .prepare(
      `SELECT gs.*, u.username as ownerUsername,
              (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id = gs.id) as memberCount
       FROM group_streaks gs JOIN users u ON u.id = gs.owner_id`
    )
    .all();

  res.json({ friends, couples, groups });
});

const streakAdjustSchema = z.object({
  currentDays: z.number().int().min(0).max(5000),
  reason: z.string().trim().min(3).max(200),
});

router.patch('/streaks/:type/:id/adjust', requirePermission('streaks.manage'), (req, res) => {
  const type = String(req.params.type).toUpperCase();
  const id = String(req.params.id);
  const parsed = streakAdjustSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid day count and mandatory reason required.' });
    return;
  }

  const table =
    type === 'FRIEND'
      ? 'friend_streaks'
      : type === 'COUPLE'
        ? 'couple_streaks'
        : type === 'GROUP'
          ? 'group_streaks'
          : null;
  if (!table) {
    res.status(400).json({ error: 'Invalid streak type.' });
    return;
  }

  const db = getDb();
  const row = db.prepare(`SELECT current_days FROM ${table} WHERE id = ?`).get(id) as
    | { current_days: number }
    | undefined;
  if (!row) {
    res.status(404).json({ error: 'Streak record not found.' });
    return;
  }

  db.prepare(
    `UPDATE ${table} SET current_days = ?, longest_days = MAX(longest_days, ?) WHERE id = ?`
  ).run(parsed.data.currentDays, parsed.data.currentDays, id);

  recordAudit({
    actorId: req.auth!.userId,
    actorRole: req.auth!.role,
    action: 'STREAK_MANUAL_CORRECTION',
    targetEntity: `${type}_STREAK`,
    targetId: id,
    previousState: { currentDays: row.current_days },
    newState: { currentDays: parsed.data.currentDays },
    reason: parsed.data.reason,
    ip: req.ip,
  });

  res.json({ ok: true });
});

router.patch('/groups/:id/status', requirePermission('groups.manage'), (req, res) => {
  const id = String(req.params.id);
  const status = req.body?.status === 'SUSPENDED' ? 'SUSPENDED' : 'ACTIVE';
  const reason = String(req.body?.reason || 'Administrative group action').slice(0, 200);
  const db = getDb();
  db.prepare('UPDATE group_streaks SET status = ? WHERE id = ?').run(status, id);
  recordAudit({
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
});

router.get('/economy', requirePermission('wallet.view'), (_req, res) => {
  const db = getDb();
  const gifts = db.prepare('SELECT * FROM gifts ORDER BY coin_price ASC').all();
  const transactions = db
    .prepare(
      `SELECT wt.*, u.username FROM wallet_transactions wt
       JOIN users u ON u.id = wt.user_id
       ORDER BY wt.created_at DESC LIMIT 60`
    )
    .all();
  const subscriptions = db
    .prepare(
      `SELECT ps.*, u.username, u.display_name as displayName
       FROM premium_subscriptions ps JOIN users u ON u.id = ps.user_id
       ORDER BY ps.started_at DESC LIMIT 40`
    )
    .all();
  res.json({ gifts, transactions, subscriptions });
});

const walletAdjustSchema = z.object({
  userId: z.string().min(1),
  delta: z.number().int().min(-100000).max(100000).refine((v) => v !== 0, 'Delta cannot be 0'),
  reason: z.string().trim().min(4).max(200),
});

router.post('/wallet/adjust', requirePermission('wallet.adjust'), (req, res) => {
  const parsed = walletAdjustSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid adjustment.' });
    return;
  }

  try {
    const out = withTransaction((tx) => {
      const wallet = tx
        .prepare('SELECT balance FROM wallets WHERE user_id = ?')
        .get(parsed.data.userId) as { balance: number } | undefined;
      if (!wallet) throw new Error('WALLET_NOT_FOUND');

      const nextBalance = wallet.balance + parsed.data.delta;
      if (nextBalance < 0) throw new Error('NEGATIVE_BALANCE');

      if (parsed.data.delta > 0) {
        tx.prepare(
          "UPDATE wallets SET balance = ?, total_earned = total_earned + ?, updated_at = datetime('now') WHERE user_id = ?"
        ).run(nextBalance, parsed.data.delta, parsed.data.userId);
      } else {
        tx.prepare(
          "UPDATE wallets SET balance = ?, total_spent = total_spent + ?, updated_at = datetime('now') WHERE user_id = ?"
        ).run(nextBalance, Math.abs(parsed.data.delta), parsed.data.userId);
      }

      tx.prepare(
        `INSERT INTO wallet_transactions (id, user_id, type, amount, title, subtitle)
         VALUES (?, ?, 'ADMIN_ADJUSTMENT', ?, 'Official NPost Adjustment', ?)`
      ).run(
        `wtx_${crypto.randomUUID().slice(0, 10)}`,
        parsed.data.userId,
        parsed.data.delta,
        parsed.data.reason
      );

      return { previousBalance: wallet.balance, newBalance: nextBalance };
    });

    recordAudit({
      actorId: req.auth!.userId,
      actorRole: req.auth!.role,
      action: 'WALLET_ADJUSTMENT',
      targetEntity: 'WALLET',
      targetId: parsed.data.userId,
      previousState: { balance: out.previousBalance },
      newState: { balance: out.newBalance, delta: parsed.data.delta },
      reason: parsed.data.reason,
      ip: req.ip,
    });

    res.json({ ok: true, ...out });
  } catch (err) {
    if (err instanceof Error && err.message === 'NEGATIVE_BALANCE') {
      res.status(400).json({ error: 'Adjustment would result in a negative coin balance.' });
      return;
    }
    res.status(404).json({ error: 'Target wallet not found.' });
  }
});

const upsertGiftSchema = z.object({
  id: z.string().optional(),
  name: z.string().trim().min(2).max(30),
  icon: z.enum(['flame', 'heart', 'star', 'trophy']).default('star'),
  description: z.string().trim().min(4).max(120),
  coinPrice: z.number().int().min(10).max(50000),
  category: z.enum(['FEATURED', 'STANDARD', 'PREMIUM']).default('STANDARD'),
  enabled: z.boolean().default(true),
});

router.post('/gifts', requirePermission('gifts.manage'), (req, res) => {
  const parsed = upsertGiftSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid gift definition.' });
    return;
  }
  const db = getDb();
  const id = parsed.data.id || `g_${crypto.randomUUID().slice(0, 8)}`;
  const slug = parsed.data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');

  db.prepare(
    `INSERT INTO gifts (id, slug, name, icon, description, coin_price, category, enabled)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       icon = excluded.icon,
       description = excluded.description,
       coin_price = excluded.coin_price,
       category = excluded.category,
       enabled = excluded.enabled`
  ).run(
    id,
    slug,
    parsed.data.name,
    parsed.data.icon,
    parsed.data.description,
    parsed.data.coinPrice,
    parsed.data.category,
    parsed.data.enabled ? 1 : 0
  );

  recordAudit({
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
});

router.get('/announcements', requirePermission('announcements.manage'), (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT a.*, u.username as authorUsername FROM announcements a
       JOIN users u ON u.id = a.created_by ORDER BY a.created_at DESC`
    )
    .all();
  res.json({ announcements: rows });
});

const announcementSchema = z.object({
  title: z.string().trim().min(3).max(80),
  body: z.string().trim().min(5).max(300),
  targetSegment: z.enum(['ALL', 'PREMIUM', 'STAFF']).default('ALL'),
  confirmBroadcast: z.literal(true),
});

router.post('/announcements', requirePermission('announcements.manage'), (req, res) => {
  const parsed = announcementSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Title, body, and explicit broadcast confirmation required.' });
    return;
  }

  const db = getDb();
  const users = db
    .prepare(
      parsed.data.targetSegment === 'STAFF'
        ? "SELECT id FROM users WHERE role != 'USER' AND status = 'ACTIVE'"
        : parsed.data.targetSegment === 'PREMIUM'
          ? "SELECT DISTINCT user_id as id FROM premium_subscriptions WHERE status = 'ACTIVE'"
          : "SELECT id FROM users WHERE status = 'ACTIVE'"
    )
    .all() as { id: string }[];

  const annId = `ann_${crypto.randomUUID().slice(0, 10)}`;
  withTransaction((tx) => {
    tx.prepare(
      `INSERT INTO announcements (id, title, body, target_segment, created_by, delivered_count)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(
      annId,
      parsed.data.title,
      parsed.data.body,
      parsed.data.targetSegment,
      req.auth!.userId,
      users.length
    );

    const insNotif = tx.prepare(
      `INSERT INTO notifications (id, user_id, category, type, actor_id, title, body)
       VALUES (?, ?, 'SYSTEM', 'ANNOUNCEMENT', ?, ?, ?)`
    );
    for (const u of users) {
      insNotif.run(
        `n_${crypto.randomUUID().slice(0, 10)}`,
        u.id,
        req.auth!.userId,
        parsed.data.title,
        parsed.data.body
      );
    }
  });

  recordAudit({
    actorId: req.auth!.userId,
    actorRole: req.auth!.role,
    action: 'ANNOUNCEMENT_PUBLISHED',
    targetEntity: 'ANNOUNCEMENT',
    targetId: annId,
    newState: { segment: parsed.data.targetSegment, deliveredCount: users.length },
    reason: parsed.data.title,
    ip: req.ip,
  });

  res.status(201).json({ ok: true, id: annId, deliveredCount: users.length });
});

router.get('/roles', requirePermission('roles.manage'), (_req, res) => {
  const db = getDb();
  const rows = db.prepare('SELECT role, permission FROM role_permissions').all() as {
    role: RoleName;
    permission: PermissionKey;
  }[];

  const byRole: Record<RoleName, PermissionKey[]> = {
    USER: [],
    SUPPORT: [],
    MODERATOR: [],
    ADMIN: [],
    DEVELOPER: [...ALL_PERMISSIONS],
  };

  for (const r of rows) {
    if (r.role !== 'DEVELOPER') {
      byRole[r.role].push(r.permission);
    }
  }

  res.json({
    allPermissions: ALL_PERMISSIONS,
    rolePermissions: byRole,
    defaults: DEFAULT_ROLE_PERMISSIONS,
  });
});

const rolePermSchema = z.object({
  role: z.enum(['SUPPORT', 'MODERATOR', 'ADMIN']),
  permissions: z.array(z.enum(ALL_PERMISSIONS)),
  reason: z.string().trim().min(3).max(200),
});

router.put('/roles/permissions', requirePermission('permissions.manage'), (req, res) => {
  const parsed = rolePermSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid role permissions payload.' });
    return;
  }

  withTransaction((tx) => {
    tx.prepare('DELETE FROM role_permissions WHERE role = ?').run(parsed.data.role);
    const ins = tx.prepare('INSERT INTO role_permissions (role, permission) VALUES (?, ?)');
    for (const p of parsed.data.permissions) {
      ins.run(parsed.data.role, p);
    }
  });

  recordAudit({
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
});

router.get('/audit-logs', requirePermission('audit_logs.view'), (_req, res) => {
  const db = getDb();
  const logs = db
    .prepare(
      `SELECT l.*, u.username as actorUsername, u.display_name as actorName
       FROM admin_audit_logs l
       JOIN users u ON u.id = l.actor_id
       ORDER BY l.created_at DESC LIMIT 100`
    )
    .all();
  res.json({ logs });
});

router.get('/settings', requirePermission('system.configure'), (_req, res) => {
  const db = getDb();
  const rows = db.prepare('SELECT key, value, updated_at as updatedAt FROM platform_settings').all();
  res.json({ settings: rows });
});

router.put('/settings', requirePermission('system.configure'), (req, res) => {
  const key = String(req.body?.key || '').trim();
  const value = String(req.body?.value || '').trim();
  if (!key) {
    res.status(400).json({ error: 'Setting key is required.' });
    return;
  }
  const db = getDb();
  db.prepare(
    `INSERT INTO platform_settings (key, value, updated_by, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = datetime('now')`
  ).run(key, value, req.auth!.userId);

  recordAudit({
    actorId: req.auth!.userId,
    actorRole: req.auth!.role,
    action: 'PLATFORM_SETTING_UPDATED',
    targetEntity: 'SETTING',
    targetId: key,
    newState: { value },
    reason: `Updated ${key}`,
    ip: req.ip,
  });

  res.json({ ok: true });
});

export default router;
