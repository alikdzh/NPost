import type { Binary } from 'mongodb';
import type { PermissionKey, RoleName } from '../../shared/types';

export interface UserDoc {
  _id: string;
  telegramId: string;
  username: string;
  displayName: string;
  avatarInitials: string;
  avatarColor: string;
  avatarUrl: string | null;
  telegramPhotoUrl: string | null;
  coverUrl: string | null;
  coverMimeType: string | null;
  coverGradient: string;
  bio: string;
  categoryLabel: string;
  telegramVerified: boolean;
  telegramConnected: boolean;
  role: RoleName;
  status: 'ACTIVE' | 'SUSPENDED' | 'BANNED';
  timezone: string;
  followersSeed: number;
  followingSeed: number;
  currentStreakDays: number;
  totalStreakDays: number;
  longestStreakDays: number;
  streakFreezeCount?: number;
  streakFreezeLastUsedDay?: string | null;
  miniAppActiveUntil?: string | null;
  createdAt: string;
}

export interface RolePermissionsDoc {
  _id: RoleName;
  role: RoleName;
  permissions: PermissionKey[];
}

export interface UserCustomPermissionsDoc {
  _id: string;
  userId: string;
  permissions: PermissionKey[];
}

export interface SessionDoc {
  _id: string;
  userId: string;
  authMethod: string;
  revoked: boolean;
  expiresAt: string;
  createdAt: string;
}

export interface UserSettingsDoc {
  _id: string;
  userId: string;
  privacyProfileVisibility: 'PUBLIC' | 'FOLLOWERS_ONLY';
  showStreakOnProfile: boolean;
  allowStreakInvites: boolean;
  notificationsSocial: boolean;
  notificationsStreaks: boolean;
  notificationsGifts: boolean;
  notificationsTelegramBot: boolean;
  streakReminderEnabled?: boolean;
  streakReminderTime?: string;
  lastStreakReminderDayKey?: string | null;
  lastMidnightWarningDayKey?: string | null;
  theme: 'OBSIDIAN_VIOLET' | 'MIDNIGHT_DARK';
  language: 'en' | 'id';
}

export interface FollowDoc {
  _id: string;
  followerId: string;
  followingId: string;
  createdAt: string;
}

export interface UserBlockDoc {
  _id: string;
  blockerId: string;
  blockedId: string;
  createdAt: string;
}

export interface UserMuteDoc {
  _id: string;
  muterId: string;
  mutedId: string;
  createdAt: string;
}

export interface PostDoc {
  _id: string;
  authorId: string;
  content: string;
  hashtags: string[];
  mediaUrls: string[];
  replyPolicy: 'EVERYONE' | 'FOLLOWERS' | 'MENTIONED';
  quotedPostId: string | null;
  isAnonymous?: boolean;
  viewsCount: number;
  moderationStatus: 'VISIBLE' | 'HIDDEN' | 'REMOVED';
  moderationReason: string | null;
  createdAt: string;
}

export interface CommentDoc {
  _id: string;
  postId: string;
  parentId: string | null;
  authorId: string;
  content: string;
  moderationStatus: 'VISIBLE' | 'HIDDEN' | 'REMOVED';
  createdAt: string;
}

export interface PostLikeDoc {
  _id: string;
  userId: string;
  postId: string;
  createdAt: string;
}

export interface CommentLikeDoc {
  _id: string;
  userId: string;
  commentId: string;
  createdAt: string;
}

export interface PostRepostDoc {
  _id: string;
  userId: string;
  postId: string;
  isStitch: boolean;
  createdAt: string;
}

export interface SavedPostDoc {
  _id: string;
  userId: string;
  postId: string;
  createdAt: string;
}

export interface ReportDoc {
  _id: string;
  reporterId: string;
  targetType: 'POST' | 'COMMENT' | 'USER';
  targetId: string;
  reason: string;
  status: 'PENDING' | 'RESOLVED' | 'DISMISSED';
  reviewedBy: string | null;
  resolutionNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface FriendStreakDoc {
  _id: string;
  userAId: string;
  userBId: string;
  currentDays: number;
  longestDays: number;
  lastCompletedDay: string | null;
  frozenUntilDay?: string | null;
  status: 'ACTIVE' | 'FROZEN' | 'BROKEN';
  createdAt: string;
}

export interface CoupleStreakDoc {
  _id: string;
  userAId: string;
  userBId: string;
  currentDays: number;
  longestDays: number;
  lastCompletedDay: string | null;
  frozenUntilDay?: string | null;
  status: 'ACTIVE' | 'PENDING' | 'BROKEN';
  createdAt: string;
}

export interface GroupStreakDoc {
  _id: string;
  name: string;
  description: string;
  ownerId: string;
  visibility: 'PUBLIC' | 'INVITE_ONLY';
  minMembersPerDay: number;
  currentDays: number;
  longestDays: number;
  lastCompletedDay: string | null;
  frozenUntilDay?: string | null;
  telegramChatId: string | null;
  telegramChatTitle: string | null;
  status: 'ACTIVE' | 'SUSPENDED';
  createdAt: string;
}

export interface GroupMemberDoc {
  _id: string;
  groupId: string;
  userId: string;
  role: 'OWNER' | 'MEMBER';
  joinedAt: string;
}

export interface StreakCheckinDoc {
  _id: string;
  streakType: 'FRIEND' | 'COUPLE' | 'GROUP';
  streakId: string;
  userId: string;
  dayKey: string;
  createdAt: string;
}

export interface StreakInvitationDoc {
  _id: string;
  invitationType: 'FRIEND' | 'COUPLE' | 'GROUP';
  senderId: string;
  recipientId: string;
  groupId: string | null;
  status: 'PENDING' | 'ACCEPTED' | 'DECLINED';
  createdAt: string;
}

export interface AchievementDoc {
  _id: string;
  code: string;
  title: string;
  description: string;
  icon: string;
  rewardCoins: number;
  enabled: boolean;
}

export interface UserAchievementDoc {
  _id: string;
  userId: string;
  achievementId: string;
  unlockedAt: string;
}

export interface GiftDoc {
  _id: string;
  slug: string;
  name: string;
  icon: 'flame' | 'heart' | 'star' | 'trophy';
  description: string;
  coinPrice: number;
  category: 'FEATURED' | 'STANDARD' | 'PREMIUM';
  enabled: boolean;
}

export interface WalletDoc {
  _id: string;
  userId: string;
  balance: number;
  totalEarned: number;
  totalSpent: number;
  updatedAt: string;
}

export interface WalletTransactionDoc {
  _id: string;
  userId: string;
  type: string;
  amount: number;
  title: string;
  subtitle: string;
  idempotencyKey?: string | null;
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface GiftTransactionDoc {
  _id: string;
  giftId: string;
  senderId: string;
  recipientId: string;
  coinPrice: number;
  message: string;
  createdAt: string;
}

export interface CoinPurchaseDoc {
  _id: string;
  userId: string;
  packageCode: string;
  coinsAmount: number;
  starsAmount: number;
  telegramPaymentChargeId: string;
  status: string;
  createdAt: string;
}

export interface PremiumSubscriptionDoc {
  _id: string;
  userId: string;
  plan: 'WEEKLY' | 'MONTHLY';
  status: 'ACTIVE' | 'CANCELLED' | 'EXPIRED';
  autoRenew: boolean;
  accentTheme: string;
  startedAt: string;
  expiresAt: string;
}

export interface NotificationDoc {
  _id: string;
  userId: string;
  category: 'SOCIAL' | 'STREAK' | 'GIFTS' | 'SYSTEM';
  type: string;
  actorId: string | null;
  title: string;
  body: string;
  invitationId: string | null;
  invitationType: 'COUPLE' | 'FRIEND' | 'GROUP' | null;
  targetRoute: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface AnnouncementDoc {
  _id: string;
  title: string;
  body: string;
  targetSegment: 'ALL' | 'PREMIUM' | 'STAFF';
  createdBy: string;
  deliveredCount: number;
  status: string;
  createdAt: string;
}

export interface TelegramWebhookEventDoc {
  _id: string;
  updateId: number;
  eventType: string;
  payload: unknown;
  processedAt: string;
}

export interface PlatformSettingDoc {
  _id: string;
  key: string;
  value: string;
  updatedBy: string | null;
  updatedAt: string;
}

export interface AdminAuditLogDoc {
  _id: string;
  actorId: string;
  actorRole: RoleName;
  action: string;
  targetEntity: string;
  targetId: string;
  previousState: unknown;
  newState: unknown;
  reason: string;
  requestIp: string | null;
  createdAt: string;
}

export interface MediaAssetDoc {
  _id: string;
  userId: string;
  kind: string;
  mimeType: string;
  data: Buffer | Uint8Array | Binary;
  byteSize: number;
  createdAt: string;
}

export interface FindQueryOptions {
  projection?: Record<string, 0 | 1>;
}

export interface CursorLike<T> {
  sort(spec: Record<string, 1 | -1>): CursorLike<T>;
  limit(n: number): CursorLike<T>;
  toArray(): Promise<T[]>;
}

export interface CollectionLike<T extends { _id: string }> {
  findOne(filter: Record<string, unknown>, options?: FindQueryOptions): Promise<T | null>;
  find(filter?: Record<string, unknown>, options?: FindQueryOptions): CursorLike<T>;
  insertOne(doc: T): Promise<{ insertedId: string }>;
  insertMany(docs: T[]): Promise<{ insertedCount: number }>;
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: { upsert?: boolean }
  ): Promise<{ matchedCount: number; modifiedCount: number; upsertedCount: number }>;
  updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>
  ): Promise<{ matchedCount: number; modifiedCount: number }>;
  deleteOne(filter: Record<string, unknown>): Promise<{ deletedCount: number }>;
  deleteMany(filter: Record<string, unknown>): Promise<{ deletedCount: number }>;
  countDocuments(filter?: Record<string, unknown>): Promise<number>;
  createIndex(spec: Record<string, 1 | -1>, options?: Record<string, unknown>): Promise<string>;
}

export interface NPostCollections {
  users: CollectionLike<UserDoc>;
  role_permissions: CollectionLike<RolePermissionsDoc>;
  user_custom_permissions: CollectionLike<UserCustomPermissionsDoc>;
  sessions: CollectionLike<SessionDoc>;
  user_settings: CollectionLike<UserSettingsDoc>;
  follows: CollectionLike<FollowDoc>;
  user_blocks: CollectionLike<UserBlockDoc>;
  user_mutes: CollectionLike<UserMuteDoc>;
  posts: CollectionLike<PostDoc>;
  comments: CollectionLike<CommentDoc>;
  post_likes: CollectionLike<PostLikeDoc>;
  comment_likes: CollectionLike<CommentLikeDoc>;
  post_reposts: CollectionLike<PostRepostDoc>;
  saved_posts: CollectionLike<SavedPostDoc>;
  reports: CollectionLike<ReportDoc>;
  friend_streaks: CollectionLike<FriendStreakDoc>;
  couple_streaks: CollectionLike<CoupleStreakDoc>;
  group_streaks: CollectionLike<GroupStreakDoc>;
  group_members: CollectionLike<GroupMemberDoc>;
  streak_checkins: CollectionLike<StreakCheckinDoc>;
  streak_invitations: CollectionLike<StreakInvitationDoc>;
  achievements: CollectionLike<AchievementDoc>;
  user_achievements: CollectionLike<UserAchievementDoc>;
  gifts: CollectionLike<GiftDoc>;
  wallets: CollectionLike<WalletDoc>;
  wallet_transactions: CollectionLike<WalletTransactionDoc>;
  gift_transactions: CollectionLike<GiftTransactionDoc>;
  coin_purchases: CollectionLike<CoinPurchaseDoc>;
  premium_subscriptions: CollectionLike<PremiumSubscriptionDoc>;
  notifications: CollectionLike<NotificationDoc>;
  announcements: CollectionLike<AnnouncementDoc>;
  telegram_webhook_events: CollectionLike<TelegramWebhookEventDoc>;
  platform_settings: CollectionLike<PlatformSettingDoc>;
  admin_audit_logs: CollectionLike<AdminAuditLogDoc>;
  media_assets: CollectionLike<MediaAssetDoc>;
}
