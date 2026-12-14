import { Binary, MongoClient, type Db } from 'mongodb';
import { DEFAULT_ROLE_PERMISSIONS } from '../core/rbac';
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

function wrapMongoDb(db: Db): NPostCollections {
  const col = <T extends { _id: string }>(name: string) =>
    db.collection<T>(name) as unknown as CollectionLike<T>;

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
    new SqliteCompatCollection<T>(sqlite, name);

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
    c.sessions.createIndex({ userId: 1 }),
    c.follows.createIndex({ followerId: 1 }),
    c.follows.createIndex({ followingId: 1 }),
    c.posts.createIndex({ createdAt: -1 }),
    c.posts.createIndex({ authorId: 1, createdAt: -1 }),
    c.comments.createIndex({ postId: 1, createdAt: 1 }),
    c.post_likes.createIndex({ postId: 1 }),
    c.post_reposts.createIndex({ postId: 1 }),
    c.streak_checkins.createIndex({ streakType: 1, streakId: 1, dayKey: 1 }),
    c.wallet_transactions.createIndex({ userId: 1, createdAt: -1 }),
    c.wallet_transactions.createIndex(
      { idempotencyKey: 1 },
      { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
    ),
    c.coin_purchases.createIndex({ telegramPaymentChargeId: 1 }, { unique: true }),
    c.premium_subscriptions.createIndex({ userId: 1, expiresAt: -1 }),
    c.notifications.createIndex({ userId: 1, createdAt: -1 }),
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

export async function purgeAllUserAndDemoData(c: NPostCollections): Promise<void> {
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
    c.platform_settings.deleteMany({}),
    c.role_permissions.deleteMany({}),
    c.gifts.deleteMany({}),
    c.achievements.deleteMany({}),
  ]);
  await seedIfEmpty(c);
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
