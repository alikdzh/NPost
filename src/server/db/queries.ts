import { getCollections } from './database';
import type { PostDoc } from './types';
import { cacheDel, cacheDelByPrefix, cacheGet, cacheSet } from '../core/cache';
import { buildAnonymousAuthorSummary } from '../core/rbac';
import type { PostDTO, PublicUserSummary, UserProfileDTO } from '../../shared/types';

const USER_SUMMARY_CACHE_PREFIX = 'npost:user_summary:';
const USER_SUMMARY_TTL_SECONDS = 30;

export async function invalidateUserSummaryCache(userId?: string): Promise<void> {
  if (userId) {
    await cacheDel(`${USER_SUMMARY_CACHE_PREFIX}${userId}`);
  } else {
    await cacheDelByPrefix(USER_SUMMARY_CACHE_PREFIX);
  }
}

export async function getPublicUserSummariesBatch(
  userIds: ReadonlyArray<string>
): Promise<Map<string, PublicUserSummary>> {
  const uniqueIds = Array.from(new Set(userIds.filter((id) => Boolean(id) && id !== 'anonymous')));
  const result = new Map<string, PublicUserSummary>();
  if (uniqueIds.length === 0) return result;

  const missingIds: string[] = [];
  const cachedEntries = await Promise.all(
    uniqueIds.map(async (id) => ({
      id,
      cached: await cacheGet<PublicUserSummary>(`${USER_SUMMARY_CACHE_PREFIX}${id}`),
    }))
  );

  for (const entry of cachedEntries) {
    if (entry.cached) {
      result.set(entry.id, entry.cached);
    } else {
      missingIds.push(entry.id);
    }
  }

  if (missingIds.length === 0) {
    return result;
  }

  const db = await getCollections();
  const nowIso = new Date().toISOString();
  const [users, activeSubs] = await Promise.all([
    db.users
      .find(
        { _id: { $in: missingIds } },
        {
          projection: {
            _id: 1,
            username: 1,
            displayName: 1,
            avatarInitials: 1,
            avatarColor: 1,
            avatarUrl: 1,
            telegramPhotoUrl: 1,
            role: 1,
            telegramVerified: 1,
            bio: 1,
            categoryLabel: 1,
          },
        }
      )
      .toArray(),
    db.premium_subscriptions
      .find(
        {
          userId: { $in: missingIds },
          status: 'ACTIVE',
          expiresAt: { $gt: nowIso },
        },
        { projection: { userId: 1 } }
      )
      .toArray(),
  ]);

  const premiumSet = new Set(activeSubs.map((s) => s.userId));
  await Promise.all(
    users.map(async (u) => {
      const summary: PublicUserSummary = {
        id: u._id,
        username: u.username,
        displayName: u.displayName,
        avatarInitials: u.avatarInitials,
        avatarColor: u.avatarColor,
        avatarUrl: u.avatarUrl ?? u.telegramPhotoUrl ?? null,
        role: u.role,
        telegramVerified: u.telegramVerified,
        isPremium: premiumSet.has(u._id),
        bio: u.bio,
        categoryLabel: u.categoryLabel,
      };
      result.set(u._id, summary);
      await cacheSet(
        `${USER_SUMMARY_CACHE_PREFIX}${u._id}`,
        summary,
        USER_SUMMARY_TTL_SECONDS
      );
    })
  );

  return result;
}

export async function getPublicUserSummary(userId: string): Promise<PublicUserSummary | null> {
  if (!userId) return null;
  if (userId === 'anonymous') return buildAnonymousAuthorSummary();
  const map = await getPublicUserSummariesBatch([userId]);
  return map.get(userId) ?? null;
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
    db.premium_subscriptions.findOne(
      {
        userId: u._id,
        status: 'ACTIVE',
        expiresAt: { $gt: nowIso },
      },
      { projection: { _id: 1 } }
    ),
    db.follows.countDocuments({ followingId: targetUserId }),
    db.follows.countDocuments({ followerId: targetUserId }),
    db.posts.countDocuments({
      authorId: targetUserId,
      moderationStatus: 'VISIBLE',
      isAnonymous: { $ne: true },
    }),
    db.follows.findOne({ followerId: viewerId, followingId: targetUserId }, { projection: { _id: 1 } }),
    db.user_blocks.findOne({ blockerId: viewerId, blockedId: targetUserId }, { projection: { _id: 1 } }),
    db.user_mutes.findOne({ muterId: viewerId, mutedId: targetUserId }, { projection: { _id: 1 } }),
    db.friend_streaks
      .find(
        { $or: [{ userAId: targetUserId }, { userBId: targetUserId }] },
        { projection: { currentDays: 1 } }
      )
      .toArray(),
    db.couple_streaks
      .find(
        { $or: [{ userAId: targetUserId }, { userBId: targetUserId }] },
        { projection: { currentDays: 1 } }
      )
      .toArray(),
    db.group_members.find({ userId: targetUserId }, { projection: { groupId: 1 } }).toArray(),
    db.achievements.find({ enabled: true }).sort({ rewardCoins: -1 }).toArray(),
    db.user_achievements.find({ userId: targetUserId }).toArray(),
  ]);

  const friendMax = friendRows.reduce((max, r) => Math.max(max, r.currentDays), 0);
  const coupleMax = coupleRows.reduce((max, r) => Math.max(max, r.currentDays), 0);

  let groupMax = 0;
  if (memberRows.length > 0) {
    const groupIds = memberRows.map((m) => m.groupId);
    const groups = await db.group_streaks
      .find({ _id: { $in: groupIds } }, { projection: { currentDays: 1 } })
      .toArray();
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

/**
 * Batch-hydrates a list of posts or post IDs in O(1) DB round-trips (~7 bulk queries total
 * instead of 10-15 queries per post), eliminating the feed/profile/explore N+1 bottleneck.
 */
export async function hydratePostsBatch(
  postsOrIds: ReadonlyArray<PostDoc | string>,
  viewerId: string
): Promise<PostDTO[]> {
  if (postsOrIds.length === 0) return [];
  const db = await getCollections();

  let orderedRows: PostDoc[];
  if (typeof postsOrIds[0] === 'string') {
    const ids = postsOrIds as string[];
    const rows = await db.posts.find({ _id: { $in: ids } }).toArray();
    const rowMap = new Map(rows.map((r) => [r._id, r]));
    orderedRows = ids.map((id) => rowMap.get(id)).filter((r): r is PostDoc => Boolean(r));
  } else {
    orderedRows = postsOrIds as PostDoc[];
  }

  if (orderedRows.length === 0) return [];

  const postIds = orderedRows.map((r) => r._id);
  const quotedIds = Array.from(
    new Set(
      orderedRows
        .map((r) => r.quotedPostId)
        .filter((qid): qid is string => Boolean(qid))
    )
  );

  const [
    likesRows,
    repostsRows,
    commentsRows,
    savedRows,
    quotedRows,
  ] = await Promise.all([
    db.post_likes.find({ postId: { $in: postIds } }, { projection: { postId: 1, userId: 1 } }).toArray(),
    db.post_reposts
      .find({ postId: { $in: postIds } }, { projection: { postId: 1, userId: 1, isStitch: 1 } })
      .toArray(),
    db.comments
      .find(
        { postId: { $in: postIds }, moderationStatus: 'VISIBLE' },
        { projection: { postId: 1 } }
      )
      .toArray(),
    db.saved_posts
      .find({ userId: viewerId, postId: { $in: postIds } }, { projection: { postId: 1 } })
      .toArray(),
    quotedIds.length > 0
      ? db.posts.find({ _id: { $in: quotedIds }, moderationStatus: 'VISIBLE' }).toArray()
      : Promise.resolve([] as PostDoc[]),
  ]);

  const quotedVisibleIds = quotedRows.map((q) => q._id);
  const [quotedLikesRows, quotedRepostsRows] =
    quotedVisibleIds.length > 0
      ? await Promise.all([
          db.post_likes
            .find({ postId: { $in: quotedVisibleIds } }, { projection: { postId: 1 } })
            .toArray(),
          db.post_reposts
            .find(
              { postId: { $in: quotedVisibleIds }, isStitch: false },
              { projection: { postId: 1 } }
            )
            .toArray(),
        ])
      : [[], []];

  const neededAuthorIds = Array.from(
    new Set([
      ...orderedRows.filter((r) => !r.isAnonymous).map((r) => r.authorId),
      ...quotedRows.filter((q) => !q.isAnonymous).map((q) => q.authorId),
    ])
  );
  const userSummaryMap = await getPublicUserSummariesBatch(neededAuthorIds);

  const likesCountMap = new Map<string, number>();
  const viewerLikedSet = new Set<string>();
  for (const l of likesRows) {
    likesCountMap.set(l.postId, (likesCountMap.get(l.postId) ?? 0) + 1);
    if (l.userId === viewerId) viewerLikedSet.add(l.postId);
  }

  const repostsCountMap = new Map<string, number>();
  const stitchCountMap = new Map<string, number>();
  const viewerRepostedSet = new Set<string>();
  for (const r of repostsRows) {
    if (r.isStitch) {
      stitchCountMap.set(r.postId, (stitchCountMap.get(r.postId) ?? 0) + 1);
    } else {
      repostsCountMap.set(r.postId, (repostsCountMap.get(r.postId) ?? 0) + 1);
    }
    if (r.userId === viewerId) viewerRepostedSet.add(r.postId);
  }

  const commentsCountMap = new Map<string, number>();
  for (const c of commentsRows) {
    commentsCountMap.set(c.postId, (commentsCountMap.get(c.postId) ?? 0) + 1);
  }

  const viewerSavedSet = new Set(savedRows.map((s) => s.postId));

  const qLikesMap = new Map<string, number>();
  for (const l of quotedLikesRows) {
    qLikesMap.set(l.postId, (qLikesMap.get(l.postId) ?? 0) + 1);
  }
  const qRepostsMap = new Map<string, number>();
  for (const r of quotedRepostsRows) {
    qRepostsMap.set(r.postId, (qRepostsMap.get(r.postId) ?? 0) + 1);
  }

  const quotedMap = new Map<string, PostDTO['quotedPost']>();
  for (const qp of quotedRows) {
    const qAuthor = qp.isAnonymous
      ? buildAnonymousAuthorSummary()
      : userSummaryMap.get(qp.authorId) ?? null;
    if (!qAuthor) continue;
    quotedMap.set(qp._id, {
      id: qp._id,
      author: qAuthor,
      content: qp.content,
      hashtags: qp.hashtags ?? [],
      repostsCount: qRepostsMap.get(qp._id) ?? 0,
      likesCount: qLikesMap.get(qp._id) ?? 0,
      createdAt: qp.createdAt,
    });
  }

  const out: PostDTO[] = [];
  for (const row of orderedRows) {
    const isAnonymous = Boolean(row.isAnonymous);
    const author = isAnonymous
      ? buildAnonymousAuthorSummary()
      : userSummaryMap.get(row.authorId) ?? null;
    if (!author) continue;

    out.push({
      id: row._id,
      author,
      content: row.content,
      hashtags: row.hashtags ?? [],
      mediaUrls: row.mediaUrls ?? [],
      replyPolicy: row.replyPolicy,
      viewsCount: row.viewsCount,
      repostsCount: repostsCountMap.get(row._id) ?? 0,
      stitchCount: stitchCountMap.get(row._id) ?? 0,
      likesCount: likesCountMap.get(row._id) ?? 0,
      commentsCount: commentsCountMap.get(row._id) ?? 0,
      isLiked: viewerLikedSet.has(row._id),
      isReposted: viewerRepostedSet.has(row._id),
      isSaved: viewerSavedSet.has(row._id),
      isAnonymous,
      isOwner: row.authorId === viewerId,
      quotedPost: row.quotedPostId ? quotedMap.get(row.quotedPostId) ?? null : null,
      moderationStatus: row.moderationStatus,
      createdAt: row.createdAt,
    });
  }

  return out;
}

export async function hydratePostRow(postId: string, viewerId: string): Promise<PostDTO | null> {
  const posts = await hydratePostsBatch([postId], viewerId);
  return posts[0] ?? null;
}
