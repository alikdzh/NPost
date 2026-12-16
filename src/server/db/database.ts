import { Binary, MongoClient, type Db } from 'mongodb';
import { DEFAULT_ROLE_PERMISSIONS } from '../core/rbac';
import { recordDbLatency } from '../core/perfMetrics';
import type { PermissionKey, RoleName } from '../../shared/types';
import {
  extractCaseConflictDbName,
  resolveMongoConfig,
  type MongoRuntimeConfig,
} from './config';
import type {
  AchievementDoc,
  AdminAuditLogDoc,
  AnnouncementDoc,
  CoinPurchaseDoc,
  CollectionLike,
  CommentDoc,
  CommentLikeDoc,
  CoupleStreakDoc,
  FollowDoc,
  FriendStreakDoc,
  GiftDoc,
  GiftTransactionDoc,
  GroupMemberDoc,
  GroupStreakDoc,
  MediaAssetDoc,
  NotificationDoc,
  NPostCollections,
  PlatformSettingDoc,
  PostDoc,
  PostLikeDoc,
  PostRepostDoc,
  PremiumSubscriptionDoc,
  ReportDoc,
  RolePermissionsDoc,
  SavedPostDoc,
  SessionDoc,
  StreakCheckinDoc,
  StreakInvitationDoc,
  TelegramWebhookEventDoc,
  UserAchievementDoc,
  UserBlockDoc,
  UserCustomPermissionsDoc,
  UserDoc,
  UserMuteDoc,
  UserSettingsDoc,
  WalletDoc,
  WalletTransactionDoc,
} from './types';

declare global {
  var __npostMongoClientPromise: Promise<MongoClient> | undefined;
  var __npostMongoUri: string | undefined;
}

let cachedCollections: NPostCollections | null = null;
let cachedConfig: MongoRuntimeConfig | null = null;
let initPromise: Promise<NPostCollections> | null = null;

function instrumentCollection<T extends { _id: string }>(inner: CollectionLike<T>): CollectionLike<T> {
  const measure = async <R>(fn: () => Promise<R>): Promise<R> => {
    const start = performance.now();
    try {
      return await fn();
    } finally {
      recordDbLatency(performance.now() - start);
    }
  };

  return {
    findOne: (filter, options) => measure(() => inner.findOne(filter, options)),
    find: (filter, options) => {
      const innerCursor = inner.find(filter, options);
      const wrappedCursor = {
        sort(spec: Record<string, 1 | -1>) {
          innerCursor.sort(spec);
          return wrappedCursor;
        },
        limit(n: number) {
          innerCursor.limit(n);
          return wrappedCursor;
        },
        toArray: () => measure(() => innerCursor.toArray()),
      };
      return wrappedCursor;
    },
    insertOne: (doc) => measure(() => inner.insertOne(doc)),
    insertMany: (docs) => measure(() => inner.insertMany(docs)),
    updateOne: (filter, update, options) => measure(() => inner.updateOne(filter, update, options)),
    updateMany: (filter, update) => measure(() => inner.updateMany(filter, update)),
    deleteOne: (filter) => measure(() => inner.deleteOne(filter)),
    deleteMany: (filter) => measure(() => inner.deleteMany(filter)),
    countDocuments: (filter) => measure(() => inner.countDocuments(filter)),
    createIndex: (spec, options) => inner.createIndex(spec, options),
  };
}

function wrapMongoDb(db: Db): NPostCollections {
  const col = <T extends { _id: string }>(name: string) =>
    instrumentCollection(db.collection<T>(name) as unknown as CollectionLike<T>);

  return {
    users: col<UserDoc>('users'),
    role_permissions: col<RolePermissionsDoc>('role_permissions'),
    user_custom_permissions: col<UserCustomPermissionsDoc>('user_custom_permissions'),
    sessions: col<SessionDoc>('sessions'),
    user_settings: col<UserSettingsDoc>('user_settings'),
    follows: col<FollowDoc>('follows'),
    user_blocks: col<UserBlockDoc>('user_blocks'),
    user_mutes: col<UserMuteDoc>('user_mutes'),
    posts: col<PostDoc>('posts'),
    comments: col<CommentDoc>('comments'),
    post_likes: col<PostLikeDoc>('post_likes'),
    comment_likes: col<CommentLikeDoc>('comment_likes'),
    post_reposts: col<PostRepostDoc>('post_reposts'),
    saved_posts: col<SavedPostDoc>('saved_posts'),
    reports: col<ReportDoc>('reports'),
    friend_streaks: col<FriendStreakDoc>('friend_streaks'),
    couple_streaks: col<CoupleStreakDoc>('couple_streaks'),
    group_streaks: col<GroupStreakDoc>('group_streaks'),
    group_members: col<GroupMemberDoc>('group_members'),
    streak_checkins: col<StreakCheckinDoc>('streak_checkins'),
    streak_invitations: col<StreakInvitationDoc>('streak_invitations'),
    achievements: col<AchievementDoc>('achievements'),
    user_achievements: col<UserAchievementDoc>('user_achievements'),
    gifts: col<GiftDoc>('gifts'),
    wallets: col<WalletDoc>('wallets'),
    wallet_transactions: col<WalletTransactionDoc>('wallet_transactions'),
    gift_transactions: col<GiftTransactionDoc>('gift_transactions'),
    coin_purchases: col<CoinPurchaseDoc>('coin_purchases'),
    premium_subscriptions: col<PremiumSubscriptionDoc>('premium_subscriptions'),
    notifications: col<NotificationDoc>('notifications'),
    announcements: col<AnnouncementDoc>('announcements'),
    telegram_webhook_events: col<TelegramWebhookEventDoc>('telegram_webhook_events'),
    platform_settings: col<PlatformSettingDoc>('platform_settings'),
    admin_audit_logs: col<AdminAuditLogDoc>('admin_audit_logs'),
    media_assets: col<MediaAssetDoc>('media_assets'),
  };
}

async function wrapSqliteCompat(): Promise<NPostCollections> {
  const { openSqliteCompatDatabase, SqliteCompatCollection } = await import('./sqliteCompat');
  const sqlite = openSqliteCompatDatabase();
  const col = <T extends { _id: string }>(name: string) =>
    instrumentCollection(new SqliteCompatCollection<T>(sqlite, name));

  return {
    users: col<UserDoc>('users'),
    role_permissions: col<RolePermissionsDoc>('role_permissions'),
    user_custom_permissions: col<UserCustomPermissionsDoc>('user_custom_permissions'),
    sessions: col<SessionDoc>('sessions'),
    user_settings: col<UserSettingsDoc>('user_settings'),
    follows: col<FollowDoc>('follows'),
    user_blocks: col<UserBlockDoc>('user_blocks'),
    user_mutes: col<UserMuteDoc>('user_mutes'),
    posts: col<PostDoc>('posts'),
    comments: col<CommentDoc>('comments'),
    post_likes: col<PostLikeDoc>('post_likes'),
    comment_likes: col<CommentLikeDoc>('comment_likes'),
    post_reposts: col<PostRepostDoc>('post_reposts'),
    saved_posts: col<SavedPostDoc>('saved_posts'),
    reports: col<ReportDoc>('reports'),
    friend_streaks: col<FriendStreakDoc>('friend_streaks'),
    couple_streaks: col<CoupleStreakDoc>('couple_streaks'),
    group_streaks: col<GroupStreakDoc>('group_streaks'),
    group_members: col<GroupMemberDoc>('group_members'),
    streak_checkins: col<StreakCheckinDoc>('streak_checkins'),
    streak_invitations: col<StreakInvitationDoc>('streak_invitations'),
    achievements: col<AchievementDoc>('achievements'),
    user_achievements: col<UserAchievementDoc>('user_achievements'),
    gifts: col<GiftDoc>('gifts'),
    wallets: col<WalletDoc>('wallets'),
    wallet_transactions: col<WalletTransactionDoc>('wallet_transactions'),
    gift_transactions: col<GiftTransactionDoc>('gift_transactions'),
    coin_purchases: col<CoinPurchaseDoc>('coin_purchases'),
    premium_subscriptions: col<PremiumSubscriptionDoc>('premium_subscriptions'),
    notifications: col<NotificationDoc>('notifications'),
    announcements: col<AnnouncementDoc>('announcements'),
    telegram_webhook_events: col<TelegramWebhookEventDoc>('telegram_webhook_events'),
    platform_settings: col<PlatformSettingDoc>('platform_settings'),
    admin_audit_logs: col<AdminAuditLogDoc>('admin_audit_logs'),
    media_assets: col<MediaAssetDoc>('media_assets'),
  };
}

async function getConnectedMongoClient(uri: string): Promise<MongoClient> {
  if (!globalThis.__npostMongoClientPromise || globalThis.__npostMongoUri !== uri) {
    const client = new MongoClient(uri, {
      maxPoolSize: 10,
      minPoolSize: 0,
      serverSelectionTimeoutMS: 8000,
    });
    globalThis.__npostMongoUri = uri;
    globalThis.__npostMongoClientPromise = client.connect().catch((err) => {
      globalThis.__npostMongoClientPromise = undefined;
      globalThis.__npostMongoUri = undefined;
      throw err;
    });
  }
  return globalThis.__npostMongoClientPromise;
}

async function ensureIndexes(c: NPostCollections): Promise<void> {
  await Promise.all([
    c.users.createIndex({ telegramId: 1 }, { unique: true }),
    c.users.createIndex({ username: 1 }, { unique: true }),
    c.users.createIndex({ status: 1, currentStreakDays: -1, totalStreakDays: -1 }),
    c.users.createIndex({ status: 1, followersSeed: -1 }),
    c.sessions.createIndex({ userId: 1 }),
    c.follows.createIndex({ followerId: 1 }),
    c.follows.createIndex({ followingId: 1 }),
    c.user_blocks.createIndex({ blockerId: 1 }),
    c.user_blocks.createIndex({ blockedId: 1 }),
    c.user_mutes.createIndex({ muterId: 1 }),
    c.user_mutes.createIndex({ mutedId: 1 }),
    c.posts.createIndex({ createdAt: -1 }),
    c.posts.createIndex({ moderationStatus: 1, createdAt: -1 }),
    c.posts.createIndex({ moderationStatus: 1, authorId: 1, isAnonymous: 1, createdAt: -1 }),
    c.posts.createIndex({ authorId: 1, createdAt: -1 }),
    c.comments.createIndex({ postId: 1, createdAt: 1 }),
    c.comments.createIndex({ postId: 1, moderationStatus: 1, createdAt: 1 }),
    c.comments.createIndex({ authorId: 1, moderationStatus: 1, createdAt: -1 }),
    c.post_likes.createIndex({ postId: 1 }),
    c.post_likes.createIndex({ userId: 1, createdAt: -1 }),
    c.comment_likes.createIndex({ commentId: 1 }),
    c.post_reposts.createIndex({ postId: 1, isStitch: 1 }),
    c.saved_posts.createIndex({ userId: 1, postId: 1 }),
    c.friend_streaks.createIndex({ userAId: 1 }),
    c.friend_streaks.createIndex({ userBId: 1 }),
    c.couple_streaks.createIndex({ userAId: 1 }),
    c.couple_streaks.createIndex({ userBId: 1 }),
    c.couple_streaks.createIndex({ status: 1, currentDays: -1 }),
    c.group_streaks.createIndex({ status: 1, currentDays: -1 }),
    c.group_members.createIndex({ userId: 1 }),
    c.group_members.createIndex({ groupId: 1 }),
    c.streak_checkins.createIndex({ streakType: 1, streakId: 1, dayKey: 1 }),
    c.streak_invitations.createIndex({ recipientId: 1, status: 1, createdAt: -1 }),
    c.wallet_transactions.createIndex({ userId: 1, createdAt: -1 }),
    c.wallet_transactions.createIndex(
      { idempotencyKey: 1 },
      { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
    ),
    c.coin_purchases.createIndex({ telegramPaymentChargeId: 1 }, { unique: true }),
    c.premium_subscriptions.createIndex({ userId: 1, status: 1, expiresAt: -1 }),
    c.notifications.createIndex({ userId: 1, createdAt: -1 }),
    c.notifications.createIndex({ userId: 1, isRead: 1 }),
    c.admin_audit_logs.createIndex({ createdAt: -1 }),
    c.media_assets.createIndex({ userId: 1, createdAt: -1 }),
  ]);
}

/**
 * Ensures production system configuration and catalogs exist without creating any fake user data:
 * - role_permissions
 * - gifts catalog
 * - achievements catalog
 * - platform_settings defaults
 */
export async function seedIfEmpty(c: NPostCollections): Promise<void> {
  const nowIso = new Date().toISOString();

  // Ensure every RBAC role has a role_permissions document
  const existingRoles = await c.role_permissions.find().toArray();
  const existingRoleIds = new Set(existingRoles.map((r) => r._id));
  const missingRoleDocs: RolePermissionsDoc[] = (
    Object.keys(DEFAULT_ROLE_PERMISSIONS) as RoleName[]
  )
    .filter((role) => !existingRoleIds.has(role))
    .map((role) => ({
      _id: role,
      role,
      permissions: [...DEFAULT_ROLE_PERMISSIONS[role]] as PermissionKey[],
    }));
  if (missingRoleDocs.length > 0) {
    await c.role_permissions.insertMany(missingRoleDocs);
  }
  const existingAdmin = existingRoles.find((r) => r._id === 'ADMIN');
  if (existingAdmin && !existingAdmin.permissions.includes('wallet.adjust')) {
    await c.role_permissions.updateOne(
      { _id: 'ADMIN' },
      { $set: { permissions: Array.from(new Set([...existingAdmin.permissions, 'wallet.adjust'])) } }
    );
  }

  // Ensure gift catalog exists
  if ((await c.gifts.countDocuments()) === 0) {
    await c.gifts.insertMany([
      {
        _id: 'g_flame',
        slug: 'flame',
        name: 'Flame',
        icon: 'flame',
        description: 'Keep their streak burning bright.',
        coinPrice: 120,
        category: 'FEATURED',
        enabled: true,
      },
      {
        _id: 'g_heart',
        slug: 'heart',
        name: 'Heart',
        icon: 'heart',
        description: 'Send warm appreciation to a friend.',
        coinPrice: 80,
        category: 'FEATURED',
        enabled: true,
      },
      {
        _id: 'g_star',
        slug: 'star',
        name: 'Star',
        icon: 'star',
        description: 'Celebrate a shining daily milestone.',
        coinPrice: 60,
        category: 'STANDARD',
        enabled: true,
      },
      {
        _id: 'g_trophy',
        slug: 'trophy',
        name: 'Trophy',
        icon: 'trophy',
        description: 'Crown a legendary streak champion.',
        coinPrice: 240,
        category: 'PREMIUM',
        enabled: true,
      },
    ]);
  }

  // Ensure achievement definitions exist
  if ((await c.achievements.countDocuments()) === 0) {
    await c.achievements.insertMany([
      {
        _id: 'ach_100_day',
        code: '100_DAY_CLUB',
        title: '100 DAY CLUB',
        description: 'Maintain a 100-day continuous streak.',
        icon: 'flame',
        rewardCoins: 500,
        enabled: true,
      },
      {
        _id: 'ach_1k_streak',
        code: '1K_STREAK',
        title: '1K STREAK',
        description: 'Accumulate 1,000 total streak days.',
        icon: 'zap',
        rewardCoins: 750,
        enabled: true,
      },
      {
        _id: 'ach_couple',
        code: 'COUPLE_GOALS',
        title: 'COUPLE GOALS',
        description: 'Reach 60+ days on a Couple Streak.',
        icon: 'heart',
        rewardCoins: 300,
        enabled: true,
      },
      {
        _id: 'ach_100_post',
        code: '100_POST',
        title: '100 POST',
        description: 'Share 100 moments with your circle.',
        icon: 'sparkles',
        rewardCoins: 250,
        enabled: true,
      },
      {
        _id: 'ach_admin',
        code: 'ADMIN',
        title: 'ADMIN',
        description: 'Verified NPost Community Administrator.',
        icon: 'shield',
        rewardCoins: 0,
        enabled: true,
      },
      {
        _id: 'ach_s2_prem',
        code: 'S2_PREMIUM',
        title: 'S2 PREMIUM',
        description: 'Season 2 NPost Premium Supporter.',
        icon: 'crown',
        rewardCoins: 200,
        enabled: true,
      },
    ]);
  }

  // Ensure default platform settings exist
  const existingSettings = await c.platform_settings.find().toArray();
  const existingSettingIds = new Set(existingSettings.map((s) => s._id));
  const envBotUsername = (process.env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, '');
  const defaultSettings: PlatformSettingDoc[] = [
    {
      _id: 'bot_username',
      key: 'bot_username',
      value: envBotUsername,
      updatedBy: 'system',
      updatedAt: nowIso,
    },
    {
      _id: 'daily_checkin_reward_coins',
      key: 'daily_checkin_reward_coins',
      value: '20',
      updatedBy: 'system',
      updatedAt: nowIso,
    },
    {
      _id: 'milestone_bonus_coins',
      key: 'milestone_bonus_coins',
      value: '250',
      updatedBy: 'system',
      updatedAt: nowIso,
    },
    {
      _id: 'maintenance_mode',
      key: 'maintenance_mode',
      value: 'false',
      updatedBy: 'system',
      updatedAt: nowIso,
    },
  ].filter((s) => !existingSettingIds.has(s._id));

  if (defaultSettings.length > 0) {
    await c.platform_settings.insertMany(defaultSettings);
  }
}

export const USER_CONTENT_COLLECTIONS = [
  'users',
  'user_custom_permissions',
  'sessions',
  'user_settings',
  'follows',
  'user_blocks',
  'user_mutes',
  'posts',
  'comments',
  'post_likes',
  'comment_likes',
  'post_reposts',
  'saved_posts',
  'reports',
  'friend_streaks',
  'couple_streaks',
  'group_streaks',
  'group_members',
  'streak_checkins',
  'streak_invitations',
  'user_achievements',
  'wallets',
  'wallet_transactions',
  'gift_transactions',
  'coin_purchases',
  'premium_subscriptions',
  'notifications',
  'announcements',
  'telegram_webhook_events',
  'admin_audit_logs',
  'media_assets',
] as const;

export const SYSTEM_CATALOG_COLLECTIONS = [
  'role_permissions',
  'gifts',
  'achievements',
  'platform_settings',
] as const;

const LEGACY_DEMO_USER_IDS = new Set([
  'u_nadia',
  'u_alice',
  'u_elena',
  'u_kevin',
  'u_marcus',
  'u_sarah',
  'u_diana',
  'u_rachel',
  'u_alex',
  'u_dev',
  'u_admin',
  'u_mod',
  'u_support',
]);

const LEGACY_DEMO_USERNAMES = new Set([
  'nadiaanindya',
  'alice',
  'alice_chen',
  'elena',
  'elena_r',
  'kevin',
  'kevin_w',
  'marcus',
  'sarah',
  'diana',
  'rachel',
  'alex',
  'dev_npost',
  'admin_npost',
  'mod_npost',
  'support_npost',
]);

export function isLegacyDemoUser(user: Partial<UserDoc> | null | undefined): boolean {
  if (!user) return true;
  const id = String(user._id || '').trim();
  const username = String(user.username || '').trim().toLowerCase();
  if (user.telegramConnected !== true) return true;
  if (LEGACY_DEMO_USER_IDS.has(id) || /^u_(demo|test|seed)/i.test(id)) return true;
  if (LEGACY_DEMO_USERNAMES.has(username)) return true;
  return false;
}

async function clearUserContentCollections(c: NPostCollections, rawDb?: Db): Promise<void> {
  await Promise.all([
    c.users.deleteMany({}),
    c.user_custom_permissions.deleteMany({}),
    c.sessions.deleteMany({}),
    c.user_settings.deleteMany({}),
    c.follows.deleteMany({}),
    c.user_blocks.deleteMany({}),
    c.user_mutes.deleteMany({}),
    c.posts.deleteMany({}),
    c.comments.deleteMany({}),
    c.post_likes.deleteMany({}),
    c.comment_likes.deleteMany({}),
    c.post_reposts.deleteMany({}),
    c.saved_posts.deleteMany({}),
    c.reports.deleteMany({}),
    c.friend_streaks.deleteMany({}),
    c.couple_streaks.deleteMany({}),
    c.group_streaks.deleteMany({}),
    c.group_members.deleteMany({}),
    c.streak_checkins.deleteMany({}),
    c.streak_invitations.deleteMany({}),
    c.user_achievements.deleteMany({}),
    c.wallets.deleteMany({}),
    c.wallet_transactions.deleteMany({}),
    c.gift_transactions.deleteMany({}),
    c.coin_purchases.deleteMany({}),
    c.premium_subscriptions.deleteMany({}),
    c.notifications.deleteMany({}),
    c.announcements.deleteMany({}),
    c.telegram_webhook_events.deleteMany({}),
    c.admin_audit_logs.deleteMany({}),
    c.media_assets.deleteMany({}),
  ]);

  if (rawDb) {
    const catalogSet = new Set<string>(SYSTEM_CATALOG_COLLECTIONS);
    const existingCols = await rawDb.listCollections({}, { nameOnly: true }).toArray();
    for (const colInfo of existingCols) {
      if (colInfo.name.startsWith('system.') || catalogSet.has(colInfo.name)) continue;
      await rawDb.collection(colInfo.name).deleteMany({});
    }
  }
}

export async function purgeAllUserAndDemoData(c: NPostCollections): Promise<void> {
  await clearUserContentCollections(c);
  await Promise.all([
    c.platform_settings.deleteMany({}),
    c.role_permissions.deleteMany({}),
    c.gifts.deleteMany({}),
    c.achievements.deleteMany({}),
  ]);
  await seedIfEmpty(c);
}

async function isNPostDatabase(db: Db): Promise<boolean> {
  const cols = await db.listCollections({}, { nameOnly: true }).toArray();
  const names = new Set(cols.map((col) => col.name));
  return (
    names.has('friend_streaks') ||
    names.has('couple_streaks') ||
    names.has('streak_checkins') ||
    names.has('role_permissions') ||
    (names.has('users') && names.has('posts'))
  );
}

async function clearMongoDatabaseUserRecords(
  db: Db,
  options: { includeCatalogs?: boolean } = {}
): Promise<void> {
  const cols = await db.listCollections({}, { nameOnly: true }).toArray();
  const catalogSet = new Set<string>(SYSTEM_CATALOG_COLLECTIONS);
  for (const colInfo of cols) {
    if (colInfo.name.startsWith('system.')) continue;
    if (!options.includeCatalogs && catalogSet.has(colInfo.name)) continue;
    await db.collection(colInfo.name).deleteMany({});
  }
}

async function deleteTargetedUsersAndData(
  c: NPostCollections,
  targetUserIds: string[]
): Promise<void> {
  if (targetUserIds.length === 0) return;
  const demoPosts = await c.posts.find({ authorId: { $in: targetUserIds } }).toArray();
  const demoPostIds = demoPosts.map((p) => p._id);

  await Promise.all([
    c.users.deleteMany({ _id: { $in: targetUserIds } }),
    c.user_custom_permissions.deleteMany({ userId: { $in: targetUserIds } }),
    c.sessions.deleteMany({ userId: { $in: targetUserIds } }),
    c.user_settings.deleteMany({ userId: { $in: targetUserIds } }),
    c.follows.deleteMany({ $or: [{ followerId: { $in: targetUserIds } }, { followingId: { $in: targetUserIds } }] }),
    c.user_blocks.deleteMany({ $or: [{ blockerId: { $in: targetUserIds } }, { blockedId: { $in: targetUserIds } }] }),
    c.user_mutes.deleteMany({ $or: [{ muterId: { $in: targetUserIds } }, { mutedId: { $in: targetUserIds } }] }),
    c.posts.deleteMany({ authorId: { $in: targetUserIds } }),
    c.comments.deleteMany({
      $or: [
        { authorId: { $in: targetUserIds } },
        ...(demoPostIds.length > 0 ? [{ postId: { $in: demoPostIds } }] : []),
      ],
    }),
    c.post_likes.deleteMany({
      $or: [
        { userId: { $in: targetUserIds } },
        ...(demoPostIds.length > 0 ? [{ postId: { $in: demoPostIds } }] : []),
      ],
    }),
    c.comment_likes.deleteMany({ userId: { $in: targetUserIds } }),
    c.post_reposts.deleteMany({
      $or: [
        { userId: { $in: targetUserIds } },
        ...(demoPostIds.length > 0 ? [{ postId: { $in: demoPostIds } }] : []),
      ],
    }),
    c.saved_posts.deleteMany({
      $or: [
        { userId: { $in: targetUserIds } },
        ...(demoPostIds.length > 0 ? [{ postId: { $in: demoPostIds } }] : []),
      ],
    }),
    c.reports.deleteMany({ reporterId: { $in: targetUserIds } }),
    c.friend_streaks.deleteMany({ $or: [{ userAId: { $in: targetUserIds } }, { userBId: { $in: targetUserIds } }] }),
    c.couple_streaks.deleteMany({ $or: [{ userAId: { $in: targetUserIds } }, { userBId: { $in: targetUserIds } }] }),
    c.group_streaks.deleteMany({ ownerId: { $in: targetUserIds } }),
    c.group_members.deleteMany({ userId: { $in: targetUserIds } }),
    c.streak_checkins.deleteMany({ userId: { $in: targetUserIds } }),
    c.streak_invitations.deleteMany({ $or: [{ senderId: { $in: targetUserIds } }, { recipientId: { $in: targetUserIds } }] }),
    c.user_achievements.deleteMany({ userId: { $in: targetUserIds } }),
    c.wallets.deleteMany({ userId: { $in: targetUserIds } }),
    c.wallet_transactions.deleteMany({ userId: { $in: targetUserIds } }),
    c.gift_transactions.deleteMany({ $or: [{ senderId: { $in: targetUserIds } }, { recipientId: { $in: targetUserIds } }] }),
    c.coin_purchases.deleteMany({ userId: { $in: targetUserIds } }),
    c.premium_subscriptions.deleteMany({ userId: { $in: targetUserIds } }),
    c.notifications.deleteMany({ $or: [{ userId: { $in: targetUserIds } }, { actorId: { $in: targetUserIds } }] }),
    c.announcements.deleteMany({ createdBy: { $in: targetUserIds } }),
    c.media_assets.deleteMany({ userId: { $in: targetUserIds } }),
  ]);
}

export async function runOneTimeDemoWipeIfNeeded(
  c: NPostCollections,
  options: { rawDb?: Db; client?: MongoClient; activeDbName?: string } = {}
): Promise<void> {
  const markerId = 'demo_wipe_completed_v2';
  const marker = await c.platform_settings.findOne({ _id: markerId });
  if (marker?.value === 'true') {
    return;
  }

  const existingUsers = await c.users.find().toArray();
  const demoUsers = existingUsers.filter(isLegacyDemoUser);
  if (existingUsers.length === 0 || demoUsers.length === existingUsers.length) {
    await clearUserContentCollections(c, options.rawDb);
  } else if (demoUsers.length > 0) {
    await deleteTargetedUsersAndData(
      c,
      demoUsers.map((u) => u._id)
    );
  }

  if (options.client && options.activeDbName) {
    try {
      const listRes = await options.client.db('admin').admin().listDatabases({ nameOnly: true });
      for (const dbEntry of listRes.databases) {
        if (['admin', 'local', 'config', options.activeDbName].includes(dbEntry.name)) continue;
        const siblingDb = options.client.db(dbEntry.name);
        if (!(await isNPostDatabase(siblingDb))) continue;
        const siblingUsers = await siblingDb
          .collection<UserDoc>('users')
          .find()
          .toArray()
          .catch(() => [] as UserDoc[]);
        const siblingDemoUsers = siblingUsers.filter(isLegacyDemoUser);
        if (siblingUsers.length === 0 || siblingDemoUsers.length === siblingUsers.length) {
          await clearMongoDatabaseUserRecords(siblingDb, { includeCatalogs: true });
        } else if (siblingDemoUsers.length > 0) {
          await deleteTargetedUsersAndData(
            wrapMongoDb(siblingDb),
            siblingDemoUsers.map((u) => u._id)
          );
        }
      }
    } catch {
      // Cluster user lacks listDatabases privilege; active database wipe still completed
    }
  }

  await c.platform_settings.updateOne(
    { _id: markerId },
    {
      $set: {
        key: markerId,
        value: 'true',
        updatedBy: 'system',
        updatedAt: new Date().toISOString(),
      },
    },
    { upsert: true }
  );
}

async function resolveExistingCaseDbName(client: MongoClient, targetName: string): Promise<string> {
  try {
    const res = await client.db('admin').admin().listDatabases({ nameOnly: true });
    const match = res.databases.find(
      (d) => d.name.toLowerCase() === targetName.toLowerCase()
    );
    if (match?.name) {
      return match.name;
    }
  } catch {
    // Restricted Atlas user without listDatabases privilege; fallback to error-based resolution
  }
  return targetName;
}

async function initializeDatabase(): Promise<NPostCollections> {
  const config = resolveMongoConfig();
  cachedConfig = config;

  let collections: NPostCollections;
  if (config.mode === 'mongodb' && config.uri) {
    const client = await getConnectedMongoClient(config.uri);
    let activeDbName = await resolveExistingCaseDbName(client, config.dbName);

    const initForDbName = async (dbName: string): Promise<NPostCollections> => {
      const db = client.db(dbName);
      const cols = wrapMongoDb(db);
      await ensureIndexes(cols);
      try {
        await seedIfEmpty(cols);
      } catch (err) {
        // Ignore duplicate key races when multiple serverless instances initialize simultaneously
        if (!isDuplicateKeyError(err)) throw err;
      }
      await runOneTimeDemoWipeIfNeeded(cols, {
        rawDb: db,
        client,
        activeDbName: dbName,
      });
      return cols;
    };

    try {
      collections = await initForDbName(activeDbName);
    } catch (err) {
      const existingCaseName = extractCaseConflictDbName(err);
      if (existingCaseName && existingCaseName !== activeDbName) {
        activeDbName = existingCaseName;
        collections = await initForDbName(activeDbName);
      } else {
        throw err;
      }
    }

    cachedConfig = { ...config, dbName: activeDbName };
  } else {
    collections = await wrapSqliteCompat();
    try {
      await seedIfEmpty(collections);
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err;
    }
    await runOneTimeDemoWipeIfNeeded(collections);
  }

  cachedCollections = collections;
  return collections;
}

export async function getCollections(): Promise<NPostCollections> {
  if (cachedCollections) return cachedCollections;
  if (!initPromise) {
    initPromise = initializeDatabase().catch((err) => {
      initPromise = null;
      cachedCollections = null;
      throw err;
    });
  }
  return initPromise;
}

export function getDatabaseRuntimeInfo(): {
  mode: 'mongodb' | 'sqlite-fallback';
  dbName: string;
} {
  const cfg = cachedConfig || resolveMongoConfig();
  return {
    mode: cfg.mode,
    dbName: cfg.dbName,
  };
}

export interface DatabaseInspectionEntry {
  name: string;
  isActive: boolean;
  totalUserRecords: number;
  collections: Record<string, number>;
}

export interface DatabaseStatsSnapshot {
  mode: 'mongodb' | 'sqlite-fallback';
  activeDbName: string;
  databases: DatabaseInspectionEntry[];
}

const KEY_REPORTED_COLLECTIONS = [
  'users',
  'posts',
  'comments',
  'friend_streaks',
  'couple_streaks',
  'group_streaks',
  'wallets',
  'wallet_transactions',
  'gift_transactions',
  'notifications',
  'reports',
  'admin_audit_logs',
  'media_assets',
  'sessions',
] as const;

async function collectCountsFromCollections(c: NPostCollections): Promise<Record<string, number>> {
  const entries = await Promise.all(
    KEY_REPORTED_COLLECTIONS.map(async (name) => [name, await c[name].countDocuments()] as const)
  );
  return Object.fromEntries(entries);
}

async function collectCountsFromMongoDb(db: Db): Promise<Record<string, number>> {
  const existingCols = await db.listCollections({}, { nameOnly: true }).toArray();
  const counts: Record<string, number> = {};
  await Promise.all(
    existingCols
      .filter((col) => !col.name.startsWith('system.'))
      .map(async (col) => {
        counts[col.name] = await db.collection(col.name).countDocuments();
      })
  );
  return counts;
}

function sumUserRecords(counts: Record<string, number>): number {
  const catalogSet = new Set<string>(SYSTEM_CATALOG_COLLECTIONS);
  let total = 0;
  for (const [name, count] of Object.entries(counts)) {
    if (!catalogSet.has(name)) total += count;
  }
  return total;
}

export async function getDatabaseStatsSnapshot(): Promise<DatabaseStatsSnapshot> {
  const cols = await getCollections();
  const runtime = getDatabaseRuntimeInfo();

  if (runtime.mode === 'mongodb') {
    const cfg = resolveMongoConfig();
    if (cfg.uri) {
      const client = await getConnectedMongoClient(cfg.uri);
      const databases: DatabaseInspectionEntry[] = [];
      try {
        const listRes = await client.db('admin').admin().listDatabases({ nameOnly: true });
        for (const d of listRes.databases) {
          if (['admin', 'local', 'config'].includes(d.name)) continue;
          const db = client.db(d.name);
          const isActive = d.name === runtime.dbName;
          if (!isActive && !(await isNPostDatabase(db))) continue;
          const counts = await collectCountsFromMongoDb(db);
          databases.push({
            name: d.name,
            isActive,
            totalUserRecords: sumUserRecords(counts),
            collections: counts,
          });
        }
      } catch {
        const counts = await collectCountsFromMongoDb(client.db(runtime.dbName));
        databases.push({
          name: runtime.dbName,
          isActive: true,
          totalUserRecords: sumUserRecords(counts),
          collections: counts,
        });
      }
      return {
        mode: runtime.mode,
        activeDbName: runtime.dbName,
        databases: databases.sort((a, b) => Number(b.isActive) - Number(a.isActive)),
      };
    }
  }

  const counts = await collectCountsFromCollections(cols);
  return {
    mode: runtime.mode,
    activeDbName: runtime.dbName,
    databases: [
      {
        name: runtime.dbName,
        isActive: true,
        totalUserRecords: sumUserRecords(counts),
        collections: counts,
      },
    ],
  };
}

export async function executeAdminDatabaseWipe(options: {
  scope: 'active' | 'all_cluster_dbs';
  resetCatalogs?: boolean;
}): Promise<{ wipedDatabases: string[]; stats: DatabaseStatsSnapshot }> {
  const cols = await getCollections();
  const runtime = getDatabaseRuntimeInfo();
  const wipedDatabases: string[] = [];

  if (runtime.mode === 'mongodb') {
    const cfg = resolveMongoConfig();
    if (cfg.uri) {
      const client = await getConnectedMongoClient(cfg.uri);
      const activeDb = client.db(runtime.dbName);

      await clearUserContentCollections(cols, activeDb);
      if (options.resetCatalogs) {
        await Promise.all([
          cols.platform_settings.deleteMany({}),
          cols.role_permissions.deleteMany({}),
          cols.gifts.deleteMany({}),
          cols.achievements.deleteMany({}),
        ]);
        await seedIfEmpty(cols);
      }
      await cols.platform_settings.updateOne(
        { _id: 'demo_wipe_completed_v2' },
        {
          $set: {
            key: 'demo_wipe_completed_v2',
            value: 'true',
            updatedBy: 'admin',
            updatedAt: new Date().toISOString(),
          },
        },
        { upsert: true }
      );
      wipedDatabases.push(runtime.dbName);

      if (options.scope === 'all_cluster_dbs') {
        try {
          const listRes = await client.db('admin').admin().listDatabases({ nameOnly: true });
          for (const d of listRes.databases) {
            if (['admin', 'local', 'config', runtime.dbName].includes(d.name)) continue;
            const siblingDb = client.db(d.name);
            if (!(await isNPostDatabase(siblingDb))) continue;
            await clearMongoDatabaseUserRecords(siblingDb, { includeCatalogs: true });
            wipedDatabases.push(d.name);
          }
        } catch {
          // Cluster user lacks listDatabases privilege; active database already wiped
        }
      }

      const stats = await getDatabaseStatsSnapshot();
      return { wipedDatabases, stats };
    }
  }

  await clearUserContentCollections(cols);
  if (options.resetCatalogs) {
    await Promise.all([
      cols.platform_settings.deleteMany({}),
      cols.role_permissions.deleteMany({}),
      cols.gifts.deleteMany({}),
      cols.achievements.deleteMany({}),
    ]);
    await seedIfEmpty(cols);
  }
  await cols.platform_settings.updateOne(
    { _id: 'demo_wipe_completed_v2' },
    {
      $set: {
        key: 'demo_wipe_completed_v2',
        value: 'true',
        updatedBy: 'admin',
        updatedAt: new Date().toISOString(),
      },
    },
    { upsert: true }
  );
  wipedDatabases.push(runtime.dbName);
  const stats = await getDatabaseStatsSnapshot();
  return { wipedDatabases, stats };
}

export function toNodeBuffer(raw: unknown): Buffer {
  if (Buffer.isBuffer(raw)) return raw;
  if (raw instanceof Uint8Array) return Buffer.from(raw);
  if (raw instanceof Binary) {
    return Buffer.from(raw.buffer.subarray(0, raw.position));
  }
  if (raw && typeof raw === 'object' && 'buffer' in raw) {
    const bin = raw as { buffer: Uint8Array; position?: number };
    const end = typeof bin.position === 'number' ? bin.position : bin.buffer.byteLength;
    return Buffer.from(bin.buffer.subarray(0, end));
  }
  return Buffer.alloc(0);
}

export function toStorageBinary(buf: Buffer): Buffer | Binary {
  const cfg = cachedConfig || resolveMongoConfig();
  return cfg.mode === 'mongodb' ? new Binary(buf) : buf;
}

export function isDuplicateKeyError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && (err as { code?: number }).code === 11000);
}

export function resetDatabaseCacheForTests(): void {
  cachedCollections = null;
  cachedConfig = null;
  initPromise = null;
}
