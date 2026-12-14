import { Binary, MongoClient, type Db } from 'mongodb';
import { DEFAULT_ROLE_PERMISSIONS } from '../core/rbac';
import { getLocalDayKey, getPreviousDayKey } from '../core/streakRules';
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

export async function seedIfEmpty(c: NPostCollections): Promise<void> {
  const existing = await c.users.countDocuments();
  if (existing > 0) return;

  const nowIso = new Date().toISOString();
  const today = getLocalDayKey(new Date(), 'UTC');
  const yesterday = getPreviousDayKey(today);
  const expiresIso = new Date(Date.now() + 28 * 24 * 60 * 60 * 1000).toISOString();

  // Seed default role permissions
  const rolePermDocs: RolePermissionsDoc[] = (Object.keys(DEFAULT_ROLE_PERMISSIONS) as RoleName[]).map(
    (role) => ({
      _id: role,
      role,
      permissions: [...DEFAULT_ROLE_PERMISSIONS[role]] as PermissionKey[],
    })
  );
  await c.role_permissions.insertMany(rolePermDocs);

  const seedUsers = [
    {
      id: 'u_nadia',
      tg: '100001',
      username: 'nadiaanindya',
      name: 'Nadia Anindya',
      initials: 'N',
      color: 'from-[#8B35F5] to-[#B14AFF]',
      bio: 'Designing better habits, one day at a time.\nBuilding things with good people.',
      cat: 'Product Designer',
      verified: true,
      role: 'ADMIN' as RoleName,
      followers: 2800,
      following: 418,
      cur: 128,
      tot: 1482,
      lng: 214,
      coins: 12840,
      earned: 18420,
      spent: 5580,
      premium: true,
    },
    {
      id: 'u_dev',
      tg: '100000',
      username: 'ariakusuma',
      name: 'Aria Kusuma',
      initials: 'A',
      color: 'from-[#F59E0B] to-[#D97706]',
      bio: 'Principal platform architect at NPost. Maintaining streaks, bot webhooks & trust.',
      cat: 'Platform Lead',
      verified: true,
      role: 'DEVELOPER' as RoleName,
      followers: 5400,
      following: 120,
      cur: 186,
      tot: 2140,
      lng: 250,
      coins: 48200,
      earned: 62000,
      spent: 13800,
      premium: true,
    },
    {
      id: 'u_rani',
      tg: '100002',
      username: 'raniputri',
      name: 'Rani Putri',
      initials: 'R',
      color: 'from-[#EC4899] to-[#8B35F5]',
      bio: 'Community safety & morning habit champion. Always down for a 7AM check-in.',
      cat: 'Moderator',
      verified: true,
      role: 'MODERATOR' as RoleName,
      followers: 1940,
      following: 312,
      cur: 108,
      tot: 1240,
      lng: 164,
      coins: 6420,
      earned: 9800,
      spent: 3380,
      premium: true,
    },
    {
      id: 'u_mika',
      tg: '100003',
      username: 'mikasato',
      name: 'Mika Sato',
      initials: 'M',
      color: 'from-[#3B82F6] to-[#6366F1]',
      bio: 'Creator & member care specialist. Helping creators keep their momentum alive.',
      cat: 'Creator',
      verified: true,
      role: 'SUPPORT' as RoleName,
      followers: 3120,
      following: 290,
      cur: 142,
      tot: 1710,
      lng: 195,
      coins: 8950,
      earned: 11200,
      spent: 2250,
      premium: false,
    },
    {
      id: 'u_alya',
      tg: '100004',
      username: 'alyarahman',
      name: 'Alya Rahman',
      initials: 'A',
      color: 'from-[#A855F7] to-[#EC4899]',
      bio: 'Visual designer obsessed with daily rituals, coffee sketches, and couple streaks.',
      cat: 'Designer',
      verified: true,
      role: 'USER' as RoleName,
      followers: 1680,
      following: 245,
      cur: 112,
      tot: 1310,
      lng: 150,
      coins: 4210,
      earned: 6100,
      spent: 1890,
      premium: true,
    },
    {
      id: 'u_fajar',
      tg: '100005',
      username: 'fajarnoor',
      name: 'Fajar Noor',
      initials: 'F',
      color: 'from-[#10B981] to-[#059669]',
      bio: 'Marathon runner & early riser. Logging every sunrise mile on NPost.',
      cat: 'Runner',
      verified: false,
      role: 'USER' as RoleName,
      followers: 920,
      following: 184,
      cur: 97,
      tot: 990,
      lng: 118,
      coins: 3180,
      earned: 4500,
      spent: 1320,
      premium: false,
    },
    {
      id: 'u_ilham',
      tg: '100006',
      username: 'ilhamsidiq',
      name: 'Ilham Sidiq',
      initials: 'I',
      color: 'from-[#6366F1] to-[#8B35F5]',
      bio: 'Musician & indie producer. Tiny daily sessions add up to albums.',
      cat: 'Musician',
      verified: false,
      role: 'USER' as RoleName,
      followers: 1140,
      following: 210,
      cur: 84,
      tot: 880,
      lng: 112,
      coins: 2940,
      earned: 3900,
      spent: 960,
      premium: false,
    },
    {
      id: 'u_dimas',
      tg: '100007',
      username: 'dimas',
      name: 'Dimas Pratama',
      initials: 'D',
      color: 'from-[#8B35F5] to-[#EC4899]',
      bio: 'Building in public and keeping the 7AM Club accountable.',
      cat: 'Builder',
      verified: false,
      role: 'USER' as RoleName,
      followers: 740,
      following: 195,
      cur: 92,
      tot: 940,
      lng: 120,
      coins: 2450,
      earned: 3200,
      spent: 750,
      premium: false,
    },
  ];

  await c.users.insertMany(
    seedUsers.map((u) => ({
      _id: u.id,
      telegramId: u.tg,
      username: u.username,
      displayName: u.name,
      avatarInitials: u.initials,
      avatarColor: u.color,
      avatarUrl: null,
      telegramPhotoUrl: null,
      coverUrl: null,
      coverMimeType: null,
      coverGradient: 'from-[#2A154B] via-[#1B1230] to-[#09080F]',
      bio: u.bio,
      categoryLabel: u.cat,
      telegramVerified: u.verified,
      telegramConnected: true,
      role: u.role,
      status: 'ACTIVE',
      timezone: 'UTC',
      followersSeed: u.followers,
      followingSeed: u.following,
      currentStreakDays: u.cur,
      totalStreakDays: u.tot,
      longestStreakDays: u.lng,
      createdAt: nowIso,
    }))
  );

  await c.wallets.insertMany(
    seedUsers.map((u) => ({
      _id: u.id,
      userId: u.id,
      balance: u.coins,
      totalEarned: u.earned,
      totalSpent: u.spent,
      updatedAt: nowIso,
    }))
  );

  await c.user_settings.insertMany(
    seedUsers.map((u) => ({
      _id: u.id,
      userId: u.id,
      privacyProfileVisibility: 'PUBLIC',
      showStreakOnProfile: true,
      allowStreakInvites: true,
      notificationsSocial: true,
      notificationsStreaks: true,
      notificationsGifts: true,
      notificationsTelegramBot: true,
      theme: 'OBSIDIAN_VIOLET',
      language: 'en',
    }))
  );

  await c.premium_subscriptions.insertMany(
    seedUsers
      .filter((u) => u.premium)
      .map((u) => ({
        _id: `prem_${u.id}`,
        userId: u.id,
        plan: 'MONTHLY',
        status: 'ACTIVE',
        autoRenew: true,
        accentTheme: 'VIOLET_PRISM',
        startedAt: nowIso,
        expiresAt: expiresIso,
      }))
  );

  const followPairs: [string, string][] = [
    ['u_nadia', 'u_rani'],
    ['u_nadia', 'u_alya'],
    ['u_nadia', 'u_mika'],
    ['u_nadia', 'u_ilham'],
    ['u_rani', 'u_nadia'],
    ['u_alya', 'u_nadia'],
    ['u_mika', 'u_nadia'],
    ['u_fajar', 'u_nadia'],
    ['u_dimas', 'u_nadia'],
    ['u_dev', 'u_nadia'],
  ];
  await c.follows.insertMany(
    followPairs.map(([followerId, followingId]) => ({
      _id: `${followerId}__${followingId}`,
      followerId,
      followingId,
      createdAt: nowIso,
    }))
  );

  await c.posts.insertMany([
    {
      _id: 'p_fajar_1',
      authorId: 'u_fajar',
      content:
        'Day 21 of showing up for myself. Tiny habits, big energy. ✨\n\nSome days are easy. Some days are a choice. I’m proud of choosing to show up today.',
      hashtags: ['#OOTD', '#DailyMomentum'],
      mediaUrls: ['card://momentum-sunrise'],
      replyPolicy: 'EVERYONE',
      quotedPostId: null,
      viewsCount: 2300,
      moderationStatus: 'VISIBLE',
      moderationReason: null,
      createdAt: '2026-12-12T05:51:00.000Z',
    },
    {
      _id: 'p_rani_1',
      authorId: 'u_rani',
      content:
        'Bikin Api Yukk 🔥 Keep your morning check-ins locked before 9 AM so our 7AM Club streak keeps climbing!',
      hashtags: ['#DailyMomentum'],
      mediaUrls: [],
      replyPolicy: 'EVERYONE',
      quotedPostId: null,
      viewsCount: 134,
      moderationStatus: 'VISIBLE',
      moderationReason: null,
      createdAt: '2026-12-12T06:05:00.000Z',
    },
    {
      _id: 'p_alya_1',
      authorId: 'u_alya',
      content: 'Congrats! Nothing beats stacking 21 consecutive mornings with the circle.',
      hashtags: ['#DailyMomentum'],
      mediaUrls: [],
      replyPolicy: 'EVERYONE',
      quotedPostId: 'p_fajar_1',
      viewsCount: 890,
      moderationStatus: 'VISIBLE',
      moderationReason: null,
      createdAt: '2026-12-12T06:12:00.000Z',
    },
    {
      _id: 'p_nadia_1',
      authorId: 'u_nadia',
      content:
        'Day 128 on NPost. Designing better habits with people who actually check in every single morning makes all the difference.',
      hashtags: ['#BuildInPublic', '#DailyMomentum'],
      mediaUrls: ['card://npost-studio'],
      replyPolicy: 'EVERYONE',
      quotedPostId: null,
      viewsCount: 1420,
      moderationStatus: 'VISIBLE',
      moderationReason: null,
      createdAt: '2026-12-12T07:15:00.000Z',
    },
    {
      _id: 'p_dev_1',
      authorId: 'u_dev',
      content:
        'Rolled out timezone-aware streak boundaries and immutable coin ledgers across all NPost Mini App groups today. Check your badges!',
      hashtags: ['#BuildInPublic'],
      mediaUrls: [],
      replyPolicy: 'EVERYONE',
      quotedPostId: null,
      viewsCount: 3150,
      moderationStatus: 'VISIBLE',
      moderationReason: null,
      createdAt: '2026-12-12T08:00:00.000Z',
    },
    {
      _id: 'p_mika_1',
      authorId: 'u_mika',
      content:
        'Tip for creators: link your Telegram community chat to an NPost Group Streak so members get automated morning reminders.',
      hashtags: ['#DailyMomentum', '#BuildInPublic'],
      mediaUrls: [],
      replyPolicy: 'EVERYONE',
      quotedPostId: null,
      viewsCount: 980,
      moderationStatus: 'VISIBLE',
      moderationReason: null,
      createdAt: '2026-12-12T09:10:00.000Z',
    },
  ]);

  const likePairs: [string, string][] = [
    ['u_nadia', 'p_fajar_1'],
    ['u_rani', 'p_nadia_1'],
    ['u_alya', 'p_nadia_1'],
    ['u_mika', 'p_dev_1'],
    ['u_rani', 'p_dev_1'],
  ];
  await c.post_likes.insertMany(
    likePairs.map(([userId, postId]) => ({
      _id: `${userId}__${postId}`,
      userId,
      postId,
      createdAt: nowIso,
    }))
  );

  await c.comments.insertMany([
    {
      _id: 'c_1',
      postId: 'p_fajar_1',
      parentId: null,
      authorId: 'u_dimas',
      content: 'This is the kind of consistency that lasts.',
      moderationStatus: 'VISIBLE',
      createdAt: '2026-12-12T06:20:00.000Z',
    },
    {
      _id: 'c_2',
      postId: 'p_fajar_1',
      parentId: null,
      authorId: 'u_mika',
      content: 'Keep stacking those small wins.',
      moderationStatus: 'VISIBLE',
      createdAt: '2026-12-12T06:25:00.000Z',
    },
    {
      _id: 'c_3',
      postId: 'p_fajar_1',
      parentId: 'c_1',
      authorId: 'u_nadia',
      content: 'Rooting for day 30 next!',
      moderationStatus: 'VISIBLE',
      createdAt: '2026-12-12T06:30:00.000Z',
    },
  ]);

  await c.friend_streaks.insertMany([
    {
      _id: 'fs_nadia_ilham',
      userAId: 'u_nadia',
      userBId: 'u_ilham',
      currentDays: 42,
      longestDays: 48,
      lastCompletedDay: today,
      status: 'ACTIVE',
      createdAt: nowIso,
    },
    {
      _id: 'fs_nadia_rani',
      userAId: 'u_nadia',
      userBId: 'u_rani',
      currentDays: 42,
      longestDays: 65,
      lastCompletedDay: yesterday,
      status: 'ACTIVE',
      createdAt: nowIso,
    },
    {
      _id: 'fs_nadia_mika',
      userAId: 'u_nadia',
      userBId: 'u_mika',
      currentDays: 17,
      longestDays: 29,
      lastCompletedDay: yesterday,
      status: 'ACTIVE',
      createdAt: nowIso,
    },
  ]);

  await c.couple_streaks.insertOne({
    _id: 'cs_nadia_alya',
    userAId: 'u_nadia',
    userBId: 'u_alya',
    currentDays: 89,
    longestDays: 89,
    lastCompletedDay: yesterday,
    status: 'ACTIVE',
    createdAt: nowIso,
  });

  await c.group_streaks.insertMany([
    {
      _id: 'gs_7am',
      name: 'The 7AM Club',
      description: 'Small starts, strong finishes.',
      ownerId: 'u_nadia',
      visibility: 'PUBLIC',
      minMembersPerDay: 3,
      currentDays: 26,
      longestDays: 34,
      lastCompletedDay: yesterday,
      telegramChatId: '-100777001',
      telegramChatTitle: '7AM Club Telegram',
      status: 'ACTIVE',
      createdAt: nowIso,
    },
    {
      _id: 'gs_design',
      name: 'Design Daily',
      description: 'Ship one micro-interaction or sketch every day.',
      ownerId: 'u_alya',
      visibility: 'INVITE_ONLY',
      minMembersPerDay: 3,
      currentDays: 26,
      longestDays: 26,
      lastCompletedDay: today,
      telegramChatId: '-100777002',
      telegramChatTitle: 'Design Daily TG',
      status: 'ACTIVE',
      createdAt: nowIso,
    },
  ]);

  const groupMembersSeed: Array<{ groupId: string; userId: string; role: 'OWNER' | 'MEMBER' }> = [
    { groupId: 'gs_7am', userId: 'u_rani', role: 'MEMBER' },
    { groupId: 'gs_7am', userId: 'u_dimas', role: 'MEMBER' },
    { groupId: 'gs_7am', userId: 'u_mika', role: 'MEMBER' },
    { groupId: 'gs_7am', userId: 'u_nadia', role: 'OWNER' },
    { groupId: 'gs_7am', userId: 'u_alya', role: 'MEMBER' },
    { groupId: 'gs_design', userId: 'u_alya', role: 'OWNER' },
    { groupId: 'gs_design', userId: 'u_nadia', role: 'MEMBER' },
    { groupId: 'gs_design', userId: 'u_rani', role: 'MEMBER' },
    { groupId: 'gs_design', userId: 'u_mika', role: 'MEMBER' },
    { groupId: 'gs_design', userId: 'u_ilham', role: 'MEMBER' },
  ];
  await c.group_members.insertMany(
    groupMembersSeed.map((m) => ({
      _id: `${m.groupId}__${m.userId}`,
      groupId: m.groupId,
      userId: m.userId,
      role: m.role,
      joinedAt: nowIso,
    }))
  );

  const checkinsSeed: StreakCheckinDoc[] = [
    {
      _id: `FRIEND__fs_nadia_ilham__u_nadia__${today}`,
      streakType: 'FRIEND',
      streakId: 'fs_nadia_ilham',
      userId: 'u_nadia',
      dayKey: today,
      createdAt: '2026-12-13T07:45:00.000Z',
    },
    {
      _id: `FRIEND__fs_nadia_ilham__u_ilham__${today}`,
      streakType: 'FRIEND',
      streakId: 'fs_nadia_ilham',
      userId: 'u_ilham',
      dayKey: today,
      createdAt: '2026-12-13T08:05:00.000Z',
    },
    {
      _id: `COUPLE__cs_nadia_alya__u_alya__${today}`,
      streakType: 'COUPLE',
      streakId: 'cs_nadia_alya',
      userId: 'u_alya',
      dayKey: today,
      createdAt: '2026-12-13T08:12:00.000Z',
    },
    {
      _id: `GROUP__gs_7am__u_rani__${today}`,
      streakType: 'GROUP',
      streakId: 'gs_7am',
      userId: 'u_rani',
      dayKey: today,
      createdAt: '2026-12-13T08:00:00.000Z',
    },
    {
      _id: `GROUP__gs_7am__u_dimas__${today}`,
      streakType: 'GROUP',
      streakId: 'gs_7am',
      userId: 'u_dimas',
      dayKey: today,
      createdAt: '2026-12-13T08:01:00.000Z',
    },
    {
      _id: `GROUP__gs_7am__u_mika__${today}`,
      streakType: 'GROUP',
      streakId: 'gs_7am',
      userId: 'u_mika',
      dayKey: today,
      createdAt: '2026-12-13T08:02:00.000Z',
    },
    {
      _id: `GROUP__gs_7am__u_nadia__${today}`,
      streakType: 'GROUP',
      streakId: 'gs_7am',
      userId: 'u_nadia',
      dayKey: today,
      createdAt: '2026-12-13T08:03:00.000Z',
    },
    ...['u_alya', 'u_nadia', 'u_rani', 'u_mika', 'u_ilham'].map((uid) => ({
      _id: `GROUP__gs_design__${uid}__${today}`,
      streakType: 'GROUP' as const,
      streakId: 'gs_design',
      userId: uid,
      dayKey: today,
      createdAt: '2026-12-13T08:30:00.000Z',
    })),
  ];
  await c.streak_checkins.insertMany(checkinsSeed);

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

  await c.wallet_transactions.insertMany([
    {
      _id: 'wtx_1',
      userId: 'u_nadia',
      type: 'DAILY_CHECKIN',
      amount: 20,
      title: 'Daily check-in reward',
      subtitle: 'Today',
      createdAt: '2026-12-13T08:03:00.000Z',
    },
    {
      _id: 'wtx_2',
      userId: 'u_nadia',
      type: 'GIFT_RECEIVED',
      amount: 100,
      title: 'Gift from Rani',
      subtitle: 'Yesterday',
      createdAt: '2026-12-12T17:40:00.000Z',
    },
    {
      _id: 'wtx_3',
      userId: 'u_nadia',
      type: 'MILESTONE_REWARD',
      amount: 250,
      title: '30-day milestone',
      subtitle: 'Dec 8',
      createdAt: '2026-12-08T09:00:00.000Z',
    },
    {
      _id: 'wtx_4',
      userId: 'u_nadia',
      type: 'GIFT_SENT',
      amount: -80,
      title: 'Gift sent to Mika',
      subtitle: 'Dec 6',
      createdAt: '2026-12-06T14:20:00.000Z',
    },
  ]);

  const achievementsList = [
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
  ];
  await c.achievements.insertMany(achievementsList);
  await c.user_achievements.insertMany(
    achievementsList.map((a) => ({
      _id: `u_nadia__${a._id}`,
      userId: 'u_nadia',
      achievementId: a._id,
      unlockedAt: nowIso,
    }))
  );

  await c.streak_invitations.insertOne({
    _id: 'inv_fajar_1',
    invitationType: 'FRIEND',
    senderId: 'u_fajar',
    recipientId: 'u_nadia',
    groupId: null,
    status: 'PENDING',
    createdAt: '2026-12-13T07:30:00.000Z',
  });

  await c.notifications.insertMany([
    {
      _id: 'n_1',
      userId: 'u_nadia',
      category: 'SOCIAL',
      type: 'LIKE',
      actorId: 'u_rani',
      title: 'Rani liked your post',
      body: 'Your little wins are inspiring.',
      invitationId: null,
      invitationType: null,
      targetRoute: null,
      isRead: false,
      createdAt: '2026-12-13T08:25:00.000Z',
    },
    {
      _id: 'n_2',
      userId: 'u_nadia',
      category: 'SOCIAL',
      type: 'COMMENT',
      actorId: 'u_dimas',
      title: 'Dimas commented',
      body: '“Keep going — 30 days next!”',
      invitationId: null,
      invitationType: null,
      targetRoute: null,
      isRead: false,
      createdAt: '2026-12-13T08:10:00.000Z',
    },
    {
      _id: 'n_3',
      userId: 'u_nadia',
      category: 'STREAK',
      type: 'STREAK_INVITE',
      actorId: 'u_fajar',
      title: 'Fajar invited you to a friend streak',
      body: 'Accept the invitation to begin together.',
      invitationId: 'inv_fajar_1',
      invitationType: 'FRIEND',
      targetRoute: null,
      isRead: false,
      createdAt: '2026-12-13T07:30:00.000Z',
    },
    {
      _id: 'n_4',
      userId: 'u_nadia',
      category: 'STREAK',
      type: 'GROUP_MILESTONE',
      actorId: 'u_rani',
      title: 'Group streak achieved',
      body: 'The 7AM Club completed day 26.',
      invitationId: null,
      invitationType: null,
      targetRoute: null,
      isRead: false,
      createdAt: '2026-12-13T05:15:00.000Z',
    },
    {
      _id: 'n_5',
      userId: 'u_nadia',
      category: 'GIFTS',
      type: 'GIFT_RECEIVED',
      actorId: 'u_rani',
      title: 'You received a Flame gift',
      body: 'Rani sent you a Flame gift.',
      invitationId: null,
      invitationType: null,
      targetRoute: null,
      isRead: false,
      createdAt: '2026-12-12T17:40:00.000Z',
    },
    {
      _id: 'n_6',
      userId: 'u_nadia',
      category: 'STREAK',
      type: 'ACHIEVEMENT',
      actorId: null,
      title: 'New achievement unlocked',
      body: 'You’ve earned the 100-day badge.',
      invitationId: null,
      invitationType: null,
      targetRoute: null,
      isRead: false,
      createdAt: '2026-12-12T12:00:00.000Z',
    },
  ]);

  await c.reports.insertOne({
    _id: 'rep_1',
    reporterId: 'u_dimas',
    targetType: 'POST',
    targetId: 'p_fajar_1',
    reason: 'Check hashtag relevance in #OOTD',
    status: 'PENDING',
    reviewedBy: null,
    resolutionNote: null,
    createdAt: nowIso,
    resolvedAt: null,
  });

  await c.announcements.insertOne({
    _id: 'ann_1',
    title: 'Welcome to NPost Season 2',
    body: 'Daily streaks, Telegram group sync, and NPost Coins are live for everyone.',
    targetSegment: 'ALL',
    createdBy: 'u_dev',
    deliveredCount: 8,
    status: 'PUBLISHED',
    createdAt: nowIso,
  });

  await c.admin_audit_logs.insertOne({
    _id: 'aud_1',
    actorId: 'u_dev',
    actorRole: 'DEVELOPER',
    action: 'SYSTEM_BOOTSTRAP',
    targetEntity: 'PLATFORM',
    targetId: 'npost',
    previousState: null,
    newState: { version: '2.0.0' },
    reason: 'Initial NPost platform provisioning',
    requestIp: null,
    createdAt: nowIso,
  });

  await c.platform_settings.insertMany([
    {
      _id: 'bot_username',
      key: 'bot_username',
      value: process.env.TELEGRAM_BOT_USERNAME || 'NPostOfficialBot',
      updatedBy: 'u_dev',
      updatedAt: nowIso,
    },
    {
      _id: 'daily_checkin_reward_coins',
      key: 'daily_checkin_reward_coins',
      value: '20',
      updatedBy: 'u_dev',
      updatedAt: nowIso,
    },
    {
      _id: 'milestone_bonus_coins',
      key: 'milestone_bonus_coins',
      value: '250',
      updatedBy: 'u_dev',
      updatedAt: nowIso,
    },
    {
      _id: 'maintenance_mode',
      key: 'maintenance_mode',
      value: 'false',
      updatedBy: 'u_dev',
      updatedAt: nowIso,
    },
  ]);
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
