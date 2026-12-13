import { getDb } from './database';
import type { PostDTO, PublicUserSummary, RoleName, UserProfileDTO } from '../../shared/types';

export function getPublicUserSummary(userId: string): PublicUserSummary | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.avatar_initials, u.avatar_color,
              COALESCE(u.avatar_url, u.telegram_photo_url) as avatar_url,
              u.role, u.telegram_verified, u.bio, u.category_label,
              EXISTS(
                SELECT 1 FROM premium_subscriptions ps
                WHERE ps.user_id = u.id AND ps.status = 'ACTIVE' AND ps.expires_at > datetime('now')
              ) as is_premium
       FROM users u WHERE u.id = ?`
    )
    .get(userId) as
    | {
        id: string;
        username: string;
        display_name: string;
        avatar_initials: string;
        avatar_color: string;
        avatar_url: string | null;
        role: RoleName;
        telegram_verified: number;
        bio: string;
        category_label: string;
        is_premium: number;
      }
    | undefined;

  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    avatarInitials: row.avatar_initials,
    avatarColor: row.avatar_color,
    avatarUrl: row.avatar_url,
    role: row.role,
    telegramVerified: row.telegram_verified === 1,
    isPremium: row.is_premium === 1,
    bio: row.bio,
    categoryLabel: row.category_label,
  };
}

export function getFullUserProfile(targetUserId: string, viewerId: string): UserProfileDTO | null {
  const db = getDb();
  const u = db
    .prepare(
      `SELECT u.*,
              EXISTS(
                SELECT 1 FROM premium_subscriptions ps
                WHERE ps.user_id = u.id AND ps.status = 'ACTIVE' AND ps.expires_at > datetime('now')
              ) as is_premium
       FROM users u WHERE u.id = ?`
    )
    .get(targetUserId) as Record<string, unknown> | undefined;

  if (!u) return null;

  const followersDb = (
    db.prepare('SELECT COUNT(*) as c FROM follows WHERE following_id = ?').get(targetUserId) as {
      c: number;
    }
  ).c;
  const followingDb = (
    db.prepare('SELECT COUNT(*) as c FROM follows WHERE follower_id = ?').get(targetUserId) as {
      c: number;
    }
  ).c;
  const postsCount = (
    db
      .prepare("SELECT COUNT(*) as c FROM posts WHERE author_id = ? AND moderation_status = 'VISIBLE'")
      .get(targetUserId) as { c: number }
  ).c;

  const isFollowing = !!(
    db
      .prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?')
      .get(viewerId, targetUserId)
  );
  const isBlocked = !!(
    db
      .prepare('SELECT 1 FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?')
      .get(viewerId, targetUserId)
  );
  const isMuted = !!(
    db
      .prepare('SELECT 1 FROM user_mutes WHERE muter_id = ? AND muted_id = ?')
      .get(viewerId, targetUserId)
  );

  const friendMax = (
    db
      .prepare(
        'SELECT COALESCE(MAX(current_days), 0) as d FROM friend_streaks WHERE user_a_id = ? OR user_b_id = ?'
      )
      .get(targetUserId, targetUserId) as { d: number }
  ).d;
  const coupleMax = (
    db
      .prepare(
        'SELECT COALESCE(MAX(current_days), 0) as d FROM couple_streaks WHERE user_a_id = ? OR user_b_id = ?'
      )
      .get(targetUserId, targetUserId) as { d: number }
  ).d;
  const groupMax = (
    db
      .prepare(
        `SELECT COALESCE(MAX(gs.current_days), 0) as d
         FROM group_members gm JOIN group_streaks gs ON gs.id = gm.group_id
         WHERE gm.user_id = ?`
      )
      .get(targetUserId) as { d: number }
  ).d;

  const achievements = db
    .prepare(
      `SELECT a.id, a.code, a.title, a.description, a.icon, a.reward_coins,
              ua.unlocked_at
       FROM achievements a
       LEFT JOIN user_achievements ua ON ua.achievement_id = a.id AND ua.user_id = ?
       WHERE a.enabled = 1
       ORDER BY ua.unlocked_at DESC, a.reward_coins DESC`
    )
    .all(targetUserId) as {
    id: string;
    code: string;
    title: string;
    description: string;
    icon: string;
    reward_coins: number;
    unlocked_at: string | null;
  }[];

  return {
    id: String(u.id),
    telegramId: String(u.telegram_id),
    username: String(u.username),
    displayName: String(u.display_name),
    avatarInitials: String(u.avatar_initials),
    avatarColor: String(u.avatar_color),
    avatarUrl: ((u.avatar_url as string | null) ?? (u.telegram_photo_url as string | null)) ?? null,
    telegramPhotoUrl: (u.telegram_photo_url as string | null) ?? null,
    coverUrl: (u.cover_url as string | null) ?? null,
    coverMimeType: (u.cover_mime_type as string | null) ?? null,
    coverGradient: String(u.cover_gradient),
    role: u.role as RoleName,
    telegramVerified: Number(u.telegram_verified) === 1,
    telegramConnected: Number(u.telegram_connected) === 1,
    isPremium: Number(u.is_premium) === 1,
    bio: String(u.bio),
    categoryLabel: String(u.category_label),
    followersCount: Number(u.followers_seed) + followersDb,
    followingCount: Number(u.following_seed) + followingDb,
    postsCount,
    isFollowing,
    isBlocked,
    isMuted,
    streakStats: {
      currentDays: Number(u.current_streak_days),
      totalStreak: Number(u.total_streak_days),
      longestStreak: Number(u.longest_streak_days),
      friendDays: friendMax,
      coupleDays: coupleMax,
      groupDays: groupMax,
    },
    achievements: achievements.map((a) => ({
      id: a.id,
      code: a.code,
      title: a.title,
      description: a.description,
      icon: a.icon,
      rewardCoins: a.reward_coins,
      unlocked: Boolean(a.unlocked_at),
      unlockedAt: a.unlocked_at,
    })),
    status: u.status as 'ACTIVE' | 'SUSPENDED' | 'BANNED',
    timezone: String(u.timezone),
    createdAt: String(u.created_at),
  };
}

export function hydratePostRow(postId: string, viewerId: string): PostDTO | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM posts WHERE id = ?').get(postId) as
    | {
        id: string;
        author_id: string;
        content: string;
        hashtags_json: string;
        media_urls_json: string;
        reply_policy: 'EVERYONE' | 'FOLLOWERS' | 'MENTIONED';
        quoted_post_id: string | null;
        views_count: number;
        moderation_status: 'VISIBLE' | 'HIDDEN' | 'REMOVED';
        created_at: string;
      }
    | undefined;

  if (!row) return null;
  const author = getPublicUserSummary(row.author_id);
  if (!author) return null;

  const likesCount = (
    db.prepare('SELECT COUNT(*) as c FROM post_likes WHERE post_id = ?').get(row.id) as { c: number }
  ).c;
  const repostsCount = (
    db
      .prepare('SELECT COUNT(*) as c FROM post_reposts WHERE post_id = ? AND is_stitch = 0')
      .get(row.id) as { c: number }
  ).c;
  const stitchCount = (
    db
      .prepare('SELECT COUNT(*) as c FROM post_reposts WHERE post_id = ? AND is_stitch = 1')
      .get(row.id) as { c: number }
  ).c;
  const commentsCount = (
    db
      .prepare("SELECT COUNT(*) as c FROM comments WHERE post_id = ? AND moderation_status = 'VISIBLE'")
      .get(row.id) as { c: number }
  ).c;

  const isLiked = !!(
    db.prepare('SELECT 1 FROM post_likes WHERE user_id = ? AND post_id = ?').get(viewerId, row.id)
  );
  const isReposted = !!(
    db.prepare('SELECT 1 FROM post_reposts WHERE user_id = ? AND post_id = ?').get(viewerId, row.id)
  );
  const isSaved = !!(
    db.prepare('SELECT 1 FROM saved_posts WHERE user_id = ? AND post_id = ?').get(viewerId, row.id)
  );

  let quotedPost: PostDTO['quotedPost'] = null;
  if (row.quoted_post_id) {
    const qp = db
      .prepare("SELECT id, author_id, content, hashtags_json, created_at FROM posts WHERE id = ? AND moderation_status = 'VISIBLE'")
      .get(row.quoted_post_id) as
      | { id: string; author_id: string; content: string; hashtags_json: string; created_at: string }
      | undefined;
    if (qp) {
      const qAuthor = getPublicUserSummary(qp.author_id);
      if (qAuthor) {
        quotedPost = {
          id: qp.id,
          author: qAuthor,
          content: qp.content,
          hashtags: JSON.parse(qp.hashtags_json || '[]') as string[],
          createdAt: qp.created_at,
        };
      }
    }
  }

  return {
    id: row.id,
    author,
    content: row.content,
    hashtags: JSON.parse(row.hashtags_json || '[]') as string[],
    mediaUrls: JSON.parse(row.media_urls_json || '[]') as string[],
    replyPolicy: row.reply_policy,
    viewsCount: row.views_count,
    repostsCount,
    stitchCount,
    likesCount,
    commentsCount,
    isLiked,
    isReposted,
    isSaved,
    quotedPost,
    moderationStatus: row.moderation_status,
    createdAt: row.created_at,
  };
}
