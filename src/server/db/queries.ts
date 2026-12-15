import { getCollections } from './database';
import { buildAnonymousAuthorSummary } from '../core/rbac';
import type { PostDTO, PublicUserSummary, UserProfileDTO } from '../../shared/types';

export async function getPublicUserSummary(userId: string): Promise<PublicUserSummary | null> {
  const db = await getCollections();
  const u = await db.users.findOne({ _id: userId });
  if (!u) return null;

  const nowIso = new Date().toISOString();
  const activePremium = await db.premium_subscriptions.findOne({
    userId: u._id,
    status: 'ACTIVE',
    expiresAt: { $gt: nowIso },
  });

  return {
    id: u._id,
    username: u.username,
    displayName: u.displayName,
    avatarInitials: u.avatarInitials,
    avatarColor: u.avatarColor,
    avatarUrl: u.avatarUrl ?? u.telegramPhotoUrl ?? null,
    role: u.role,
    telegramVerified: u.telegramVerified,
    isPremium: Boolean(activePremium),
    bio: u.bio,
    categoryLabel: u.categoryLabel,
  };
}

export async function getFullUserProfile(
  targetUserId: string,
  viewerId: string
): Promise<UserProfileDTO | null> {
  const db = await getCollections();
  const u = await db.users.findOne({ _id: targetUserId });
  if (!u) return null;

  const nowIso = new Date().toISOString();
  const [
    activePremium,
    followersDb,
    followingDb,
    postsCount,
    isFollowingDoc,
    isBlockedDoc,
    isMutedDoc,
    friendRows,
    coupleRows,
    memberRows,
    achievements,
    unlockedRows,
  ] = await Promise.all([
    db.premium_subscriptions.findOne({
      userId: u._id,
      status: 'ACTIVE',
      expiresAt: { $gt: nowIso },
    }),
    db.follows.countDocuments({ followingId: targetUserId }),
    db.follows.countDocuments({ followerId: targetUserId }),
    db.posts.countDocuments({
      authorId: targetUserId,
      moderationStatus: 'VISIBLE',
      isAnonymous: { $ne: true },
    }),
    db.follows.findOne({ followerId: viewerId, followingId: targetUserId }),
    db.user_blocks.findOne({ blockerId: viewerId, blockedId: targetUserId }),
    db.user_mutes.findOne({ muterId: viewerId, mutedId: targetUserId }),
    db.friend_streaks
      .find({ $or: [{ userAId: targetUserId }, { userBId: targetUserId }] })
      .toArray(),
    db.couple_streaks
      .find({ $or: [{ userAId: targetUserId }, { userBId: targetUserId }] })
      .toArray(),
    db.group_members.find({ userId: targetUserId }).toArray(),
    db.achievements.find({ enabled: true }).sort({ rewardCoins: -1 }).toArray(),
    db.user_achievements.find({ userId: targetUserId }).toArray(),
  ]);

  const friendMax = friendRows.reduce((max, r) => Math.max(max, r.currentDays), 0);
  const coupleMax = coupleRows.reduce((max, r) => Math.max(max, r.currentDays), 0);

  let groupMax = 0;
  if (memberRows.length > 0) {
    const groupIds = memberRows.map((m) => m.groupId);
    const groups = await db.group_streaks.find({ _id: { $in: groupIds } }).toArray();
    groupMax = groups.reduce((max, g) => Math.max(max, g.currentDays), 0);
  }

  const unlockedMap = new Map(unlockedRows.map((ua) => [ua.achievementId, ua.unlockedAt]));

  const achievementDtos = achievements
    .map((a) => {
      const unlockedAt = unlockedMap.get(a._id) ?? null;
      return {
        id: a._id,
        code: a.code,
        title: a.title,
        description: a.description,
        icon: a.icon,
        rewardCoins: a.rewardCoins,
        unlocked: Boolean(unlockedAt),
        unlockedAt,
      };
    })
    .sort((a, b) => {
      if (a.unlocked !== b.unlocked) return a.unlocked ? -1 : 1;
      if (a.unlockedAt && b.unlockedAt && a.unlockedAt !== b.unlockedAt) {
        return b.unlockedAt.localeCompare(a.unlockedAt);
      }
      return b.rewardCoins - a.rewardCoins;
    });

  return {
    id: u._id,
    telegramId: u.telegramId,
    username: u.username,
    displayName: u.displayName,
    avatarInitials: u.avatarInitials,
    avatarColor: u.avatarColor,
    avatarUrl: u.avatarUrl ?? u.telegramPhotoUrl ?? null,
    telegramPhotoUrl: u.telegramPhotoUrl ?? null,
    coverUrl: u.coverUrl ?? null,
    coverMimeType: u.coverMimeType ?? null,
    coverGradient: u.coverGradient,
    role: u.role,
    telegramVerified: u.telegramVerified,
    telegramConnected: u.telegramConnected,
    isPremium: Boolean(activePremium),
    bio: u.bio,
    categoryLabel: u.categoryLabel,
    followersCount: u.followersSeed + followersDb,
    followingCount: u.followingSeed + followingDb,
    postsCount,
    isFollowing: Boolean(isFollowingDoc),
    isBlocked: Boolean(isBlockedDoc),
    isMuted: Boolean(isMutedDoc),
    streakStats: {
      currentDays: u.currentStreakDays,
      totalStreak: u.totalStreakDays,
      longestStreak: u.longestStreakDays,
      friendDays: friendMax,
      coupleDays: coupleMax,
      groupDays: groupMax,
    },
    achievements: achievementDtos,
    status: u.status,
    timezone: u.timezone,
    streakFreezeCount: u.streakFreezeCount ?? 0,
    createdAt: u.createdAt,
  };
}

export async function hydratePostRow(postId: string, viewerId: string): Promise<PostDTO | null> {
  const db = await getCollections();
  const row = await db.posts.findOne({ _id: postId });
  if (!row) return null;

  const isAnonymous = Boolean(row.isAnonymous);
  const author = isAnonymous
    ? buildAnonymousAuthorSummary()
    : await getPublicUserSummary(row.authorId);
  if (!author) return null;

  const [
    likesCount,
    repostsCount,
    stitchCount,
    commentsCount,
    isLikedDoc,
    isRepostedDoc,
    isSavedDoc,
  ] = await Promise.all([
    db.post_likes.countDocuments({ postId: row._id }),
    db.post_reposts.countDocuments({ postId: row._id, isStitch: false }),
    db.post_reposts.countDocuments({ postId: row._id, isStitch: true }),
    db.comments.countDocuments({ postId: row._id, moderationStatus: 'VISIBLE' }),
    db.post_likes.findOne({ userId: viewerId, postId: row._id }),
    db.post_reposts.findOne({ userId: viewerId, postId: row._id }),
    db.saved_posts.findOne({ userId: viewerId, postId: row._id }),
  ]);

  let quotedPost: PostDTO['quotedPost'] = null;
  if (row.quotedPostId) {
    const qp = await db.posts.findOne({ _id: row.quotedPostId, moderationStatus: 'VISIBLE' });
    if (qp) {
      const qAuthor = qp.isAnonymous
        ? buildAnonymousAuthorSummary()
        : await getPublicUserSummary(qp.authorId);
      if (qAuthor) {
        const [qRepostsCount, qLikesCount] = await Promise.all([
          db.post_reposts.countDocuments({ postId: qp._id, isStitch: false }),
          db.post_likes.countDocuments({ postId: qp._id }),
        ]);
        quotedPost = {
          id: qp._id,
          author: qAuthor,
          content: qp.content,
          hashtags: qp.hashtags ?? [],
          repostsCount: qRepostsCount,
          likesCount: qLikesCount,
          createdAt: qp.createdAt,
        };
      }
    }
  }

  return {
    id: row._id,
    author,
    content: row.content,
    hashtags: row.hashtags ?? [],
    mediaUrls: row.mediaUrls ?? [],
    replyPolicy: row.replyPolicy,
    viewsCount: row.viewsCount,
    repostsCount,
    stitchCount,
    likesCount,
    commentsCount,
    isLiked: Boolean(isLikedDoc),
    isReposted: Boolean(isRepostedDoc),
    isSaved: Boolean(isSavedDoc),
    isAnonymous,
    isOwner: row.authorId === viewerId,
    quotedPost,
    moderationStatus: row.moderationStatus,
    createdAt: row.createdAt,
  };
}
