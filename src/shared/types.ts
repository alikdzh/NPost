export type RoleName = 'USER' | 'SUPPORT' | 'MODERATOR' | 'ADMIN' | 'DEVELOPER';

export const ROLE_HIERARCHY: Record<RoleName, number> = {
  USER: 0,
  SUPPORT: 1,
  MODERATOR: 2,
  ADMIN: 3,
  DEVELOPER: 4,
};

export const ALL_PERMISSIONS = [
  'users.view',
  'users.manage',
  'users.ban',
  'posts.moderate',
  'comments.moderate',
  'reports.manage',
  'streaks.manage',
  'groups.manage',
  'wallet.view',
  'wallet.adjust',
  'payments.refund',
  'gifts.manage',
  'premium.manage',
  'achievements.manage',
  'analytics.view',
  'announcements.manage',
  'roles.manage',
  'permissions.manage',
  'audit_logs.view',
  'system.configure',
  'telegram.configure',
] as const;

export type PermissionKey = (typeof ALL_PERMISSIONS)[number];

export interface PublicUserSummary {
  id: string;
  username: string;
  displayName: string;
  avatarInitials: string;
  avatarColor: string;
  avatarUrl?: string | null;
  role: RoleName;
  telegramVerified: boolean;
  isPremium: boolean;
  bio?: string;
  categoryLabel?: string;
}

export interface UserSearchResultDTO extends PublicUserSummary {
  telegramId: string;
}

export interface UserProfileDTO extends PublicUserSummary {
  telegramId: string;
  telegramConnected: boolean;
  telegramPhotoUrl?: string | null;
  coverUrl?: string | null;
  coverMimeType?: string | null;
  coverGradient: string;
  followersCount: number;
  followingCount: number;
  postsCount: number;
  isFollowing: boolean;
  isBlocked: boolean;
  isMuted: boolean;
  streakStats: {
    currentDays: number;
    totalStreak: number;
    longestStreak: number;
    friendDays: number;
    coupleDays: number;
    groupDays: number;
  };
  achievements: AchievementDTO[];
  status: 'ACTIVE' | 'SUSPENDED' | 'BANNED';
  timezone: string;
  streakFreezeCount?: number;
  createdAt: string;
}

export interface PostDTO {
  id: string;
  author: PublicUserSummary;
  content: string;
  hashtags: string[];
  mediaUrls: string[];
  replyPolicy: 'EVERYONE' | 'FOLLOWERS' | 'MENTIONED';
  viewsCount: number;
  repostsCount: number;
  stitchCount: number;
  likesCount: number;
  commentsCount: number;
  isLiked: boolean;
  isReposted: boolean;
  isSaved: boolean;
  isAnonymous: boolean;
  isOwner?: boolean;
  quotedPost?: {
    id: string;
    author: PublicUserSummary;
    content: string;
    hashtags: string[];
    repostsCount?: number;
    likesCount?: number;
    createdAt: string;
  } | null;
  moderationStatus: 'VISIBLE' | 'HIDDEN' | 'REMOVED';
  createdAt: string;
}

export interface CommentDTO {
  id: string;
  postId: string;
  parentId: string | null;
  author: PublicUserSummary;
  content: string;
  likesCount: number;
  isLiked: boolean;
  createdAt: string;
  replies?: CommentDTO[];
}

export interface FriendStreakDTO {
  id: string;
  kind: 'FRIEND';
  partner: PublicUserSummary;
  currentDays: number;
  longestDays: number;
  myCheckedInToday: boolean;
  partnerCheckedInToday: boolean;
  checkedCountToday: number;
  nextMilestone: number;
  daysToMilestone: number;
  recentActivity: string;
  monthHistory: boolean[];
  freezeProtectedToday?: boolean;
  missedDaysPending?: number;
  status: 'ACTIVE' | 'FROZEN' | 'BROKEN';
}

export interface CoupleStreakDTO {
  id: string;
  kind: 'COUPLE';
  partner: PublicUserSummary;
  currentDays: number;
  longestDays: number;
  myCheckedInToday: boolean;
  partnerCheckedInToday: boolean;
  checkedCountToday: number;
  nextMilestone: number;
  milestones: { target: number; state: 'UNLOCKED' | 'IN_PROGRESS' | 'NEXT_UP' }[];
  recentActivity: string;
  freezeProtectedToday?: boolean;
  missedDaysPending?: number;
  status: 'ACTIVE' | 'PENDING' | 'BROKEN';
}

export interface GroupMemberCheckIn {
  user: PublicUserSummary;
  checkedInToday: boolean;
  checkedInAt: string | null;
  role: 'OWNER' | 'MEMBER';
}

export interface GroupStreakDTO {
  id: string;
  kind: 'GROUP';
  name: string;
  description: string;
  visibility: 'PUBLIC' | 'INVITE_ONLY';
  minMembersPerDay: number;
  currentDays: number;
  totalMembers: number;
  checkedInTodayCount: number;
  myCheckedInToday: boolean;
  telegramGroupLinked: boolean;
  telegramChatTitle?: string | null;
  members: GroupMemberCheckIn[];
  freezeProtectedToday?: boolean;
  missedDaysPending?: number;
  status: 'ACTIVE' | 'SUSPENDED';
}

export interface LeaderboardEntryDTO {
  rank: number;
  delta: number;
  user: PublicUserSummary;
  label: string;
  streakDays: number;
  isCurrentUser: boolean;
}

export interface GiftCatalogItemDTO {
  id: string;
  slug: string;
  name: string;
  icon: 'flame' | 'heart' | 'star' | 'trophy';
  description: string;
  coinPrice: number;
  category: 'FEATURED' | 'PREMIUM' | 'STANDARD';
  enabled: boolean;
}

export interface StreakFreezeShopInfoDTO {
  enabled: boolean;
  priceCoins: number;
  maxInventory: number;
  ownedCount: number;
  autoProtect: boolean;
}

export interface WalletSummaryDTO {
  balance: number;
  totalEarned: number;
  totalSpent: number;
  streakFreezeCount?: number;
  transactions: WalletTransactionDTO[];
}

export interface WalletTransactionDTO {
  id: string;
  type:
    | 'DAILY_CHECKIN'
    | 'GIFT_RECEIVED'
    | 'GIFT_SENT'
    | 'MILESTONE_REWARD'
    | 'COIN_PURCHASE'
    | 'SHOP_PURCHASE'
    | 'STREAK_FREEZE'
    | 'PREMIUM_SUBSCRIPTION'
    | 'REFUND'
    | 'ADMIN_ADJUSTMENT';
  amount: number;
  title: string;
  subtitle: string;
  createdAt: string;
}

export interface NotificationDTO {
  id: string;
  category: 'SOCIAL' | 'STREAK' | 'GIFTS' | 'SYSTEM';
  type: string;
  actor?: PublicUserSummary | null;
  title: string;
  body: string;
  actionRequired?: {
    invitationId: string;
    invitationType: 'COUPLE' | 'FRIEND' | 'GROUP';
    status: 'PENDING' | 'ACCEPTED' | 'DECLINED';
  } | null;
  targetRoute?: string | null;
  isRead: boolean;
  createdAt: string;
}

export interface AchievementDTO {
  id: string;
  code: string;
  title: string;
  description: string;
  icon: string;
  rewardCoins: number;
  unlocked: boolean;
  unlockedAt?: string | null;
}

export interface PremiumStatusDTO {
  isActive: boolean;
  plan: 'WEEKLY' | 'MONTHLY' | null;
  expiresAt: string | null;
  autoRenew: boolean;
  accentTheme: string;
}

export interface UserSettingsDTO {
  privacyProfileVisibility: 'PUBLIC' | 'FOLLOWERS_ONLY';
  showStreakOnProfile: boolean;
  allowStreakInvites: boolean;
  notificationsSocial: boolean;
  notificationsStreaks: boolean;
  notificationsGifts: boolean;
  notificationsTelegramBot: boolean;
  streakReminderEnabled: boolean;
  streakReminderTime: string;
  timezone: string;
  theme: 'OBSIDIAN_VIOLET' | 'MIDNIGHT_DARK';
  language: 'en' | 'id';
}
