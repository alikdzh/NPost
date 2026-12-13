import crypto from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { getDb, withTransaction } from '../db/database';
import { getFullUserProfile, getPublicUserSummary, hydratePostRow } from '../db/queries';
import { rateLimit, requireActiveAccount, requireAuth } from '../middleware/auth';
import {
  isAllowedProfileMediaUrl,
  parseAndValidateImageDataUrl,
  parseAndValidateMediaBuffer,
} from '../core/mediaValidation';
import { realtimeHub } from '../ws';
import type { CommentDTO } from '../../shared/types';

const router = Router();

router.get('/posts', requireAuth, (req, res) => {
  const feed = String(req.query.feed || 'for_you');
  const cursor = req.query.cursor ? String(req.query.cursor) : null;
  const limit = Math.min(30, Math.max(5, Number(req.query.limit || 15)));
  const viewerId = req.auth!.userId;
  const db = getDb();

  let rows: { id: string; created_at: string }[] = [];

  if (feed === 'following') {
    rows = db
      .prepare(
        `SELECT p.id, p.created_at FROM posts p
         WHERE p.moderation_status = 'VISIBLE'
           AND (p.author_id = ? OR p.author_id IN (SELECT following_id FROM follows WHERE follower_id = ?))
           AND p.author_id NOT IN (SELECT blocked_id FROM user_blocks WHERE blocker_id = ?)
           AND p.author_id NOT IN (SELECT muted_id FROM user_mutes WHERE muter_id = ?)
           ${cursor ? 'AND p.created_at < ?' : ''}
         ORDER BY p.created_at DESC LIMIT ?`
      )
      .all(
        ...(cursor
          ? [viewerId, viewerId, viewerId, viewerId, cursor, limit]
          : [viewerId, viewerId, viewerId, viewerId, limit])
      ) as { id: string; created_at: string }[];
  } else if (feed === 'trending') {
    rows = db
      .prepare(
        `SELECT p.id, p.created_at,
                (p.views_count + (SELECT COUNT(*) FROM post_likes pl WHERE pl.post_id = p.id) * 15 +
                 (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id) * 20) as score
         FROM posts p
         WHERE p.moderation_status = 'VISIBLE'
           AND p.author_id NOT IN (SELECT blocked_id FROM user_blocks WHERE blocker_id = ?)
           AND p.author_id NOT IN (SELECT muted_id FROM user_mutes WHERE muter_id = ?)
         ORDER BY score DESC, p.created_at DESC LIMIT ?`
      )
      .all(viewerId, viewerId, limit) as { id: string; created_at: string }[];
  } else {
    rows = db
      .prepare(
        `SELECT p.id, p.created_at FROM posts p
         WHERE p.moderation_status = 'VISIBLE'
           AND p.author_id NOT IN (SELECT blocked_id FROM user_blocks WHERE blocker_id = ?)
           AND p.author_id NOT IN (SELECT muted_id FROM user_mutes WHERE muter_id = ?)
           ${cursor ? 'AND p.created_at < ?' : ''}
         ORDER BY p.created_at DESC LIMIT ?`
      )
      .all(...(cursor ? [viewerId, viewerId, cursor, limit] : [viewerId, viewerId, limit])) as {
      id: string;
      created_at: string;
    }[];
  }

  const posts = rows.map((r) => hydratePostRow(r.id, viewerId)).filter(Boolean);
  const nextCursor = rows.length === limit ? rows[rows.length - 1].created_at : null;
  res.json({ posts, nextCursor });
});

const createPostSchema = z.object({
  content: z.string().trim().min(1, 'Post content cannot be empty.').max(300, 'Max 300 characters.'),
  hashtags: z.array(z.string().max(40)).max(8).optional(),
  mediaUrls: z
    .array(
      z
        .string()
        .max(2_000_000)
        .refine(
          (val) => val.startsWith('data:image/') || val.startsWith('card://') || val.startsWith('/'),
          'Invalid media format.'
        )
    )
    .max(4)
    .optional(),
  replyPolicy: z.enum(['EVERYONE', 'FOLLOWERS', 'MENTIONED']).default('EVERYONE'),
  quotedPostId: z.string().optional(),
});

router.post('/posts', requireAuth, requireActiveAccount, rateLimit(20, 60_000), (req, res) => {
  const parsed = createPostSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid post data.' });
    return;
  }

  const inlineTags = parsed.data.content.match(/#[A-Za-z0-9_]+/g) ?? [];
  const mergedTags = Array.from(
    new Set([
      ...(parsed.data.hashtags ?? []).map((t) => (t.startsWith('#') ? t : `#${t}`)),
      ...inlineTags,
    ])
  ).slice(0, 8);

  const postId = `p_${crypto.randomUUID().slice(0, 12)}`;
  const nowIso = new Date().toISOString();
  const db = getDb();

  db.prepare(
    `INSERT INTO posts (id, author_id, content, hashtags_json, media_urls_json, reply_policy, quoted_post_id, views_count, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
  ).run(
    postId,
    req.auth!.userId,
    parsed.data.content,
    JSON.stringify(mergedTags),
    JSON.stringify(parsed.data.mediaUrls ?? []),
    parsed.data.replyPolicy,
    parsed.data.quotedPostId ?? null,
    nowIso
  );

  const post = hydratePostRow(postId, req.auth!.userId);
  realtimeHub.broadcast({ type: 'POST_CREATED', payload: post });
  res.status(201).json({ post });
});

router.get('/posts/:id', requireAuth, (req, res) => {
  const postId = String(req.params.id);
  const viewerId = req.auth!.userId;
  const db = getDb();

  db.prepare('UPDATE posts SET views_count = views_count + 1 WHERE id = ?').run(postId);
  const post = hydratePostRow(postId, viewerId);
  if (!post || post.moderationStatus === 'REMOVED') {
    res.status(404).json({ error: 'Post not found.' });
    return;
  }

  const rawComments = db
    .prepare(
      `SELECT c.id, c.post_id, c.parent_id, c.author_id, c.content, c.created_at,
              (SELECT COUNT(*) FROM comment_likes cl WHERE cl.comment_id = c.id) as likes_count,
              EXISTS(SELECT 1 FROM comment_likes cl WHERE cl.comment_id = c.id AND cl.user_id = ?) as is_liked
       FROM comments c
       WHERE c.post_id = ? AND c.moderation_status = 'VISIBLE'
       ORDER BY c.created_at ASC`
    )
    .all(viewerId, postId) as {
    id: string;
    post_id: string;
    parent_id: string | null;
    author_id: string;
    content: string;
    created_at: string;
    likes_count: number;
    is_liked: number;
  }[];

  const byId = new Map<string, CommentDTO>();
  const roots: CommentDTO[] = [];

  for (const r of rawComments) {
    const author = getPublicUserSummary(r.author_id);
    if (!author) continue;
    const node: CommentDTO = {
      id: r.id,
      postId: r.post_id,
      parentId: r.parent_id,
      author,
      content: r.content,
      likesCount: r.likes_count,
      isLiked: r.is_liked === 1,
      createdAt: r.created_at,
      replies: [],
    };
    byId.set(node.id, node);
  }

  for (const node of byId.values()) {
    if (node.parentId && byId.has(node.parentId)) {
      byId.get(node.parentId)!.replies!.push(node);
    } else {
      roots.push(node);
    }
  }

  res.json({ post, comments: roots });
});

router.post('/posts/:id/like', requireAuth, (req, res) => {
  const postId = String(req.params.id);
  const userId = req.auth!.userId;
  const db = getDb();

  const post = db.prepare('SELECT id, author_id FROM posts WHERE id = ?').get(postId) as
    | { id: string; author_id: string }
    | undefined;
  if (!post) {
    res.status(404).json({ error: 'Post not found.' });
    return;
  }

  const existing = db
    .prepare('SELECT 1 FROM post_likes WHERE user_id = ? AND post_id = ?')
    .get(userId, postId);

  if (existing) {
    db.prepare('DELETE FROM post_likes WHERE user_id = ? AND post_id = ?').run(userId, postId);
  } else {
    db.prepare('INSERT INTO post_likes (user_id, post_id) VALUES (?, ?)').run(userId, postId);
    if (post.author_id !== userId) {
      const notifId = `n_${crypto.randomUUID().slice(0, 10)}`;
      db.prepare(
        `INSERT INTO notifications (id, user_id, category, type, actor_id, title, body, target_route)
         VALUES (?, ?, 'SOCIAL', 'LIKE', ?, ?, 'Liked your moment on NPost.', ?)`
      ).run(
        notifId,
        post.author_id,
        userId,
        `${req.auth!.displayName} liked your post`,
        `/post/${postId}`
      );
      realtimeHub.broadcast({ type: 'NOTIFICATION_NEW', payload: { userId: post.author_id } });
    }
  }

  const updated = hydratePostRow(postId, userId);
  res.json({ post: updated });
});

router.post('/posts/:id/repost', requireAuth, requireActiveAccount, (req, res) => {
  const postId = String(req.params.id);
  const userId = req.auth!.userId;
  const isStitch = req.body?.isStitch ? 1 : 0;
  const db = getDb();

  const existing = db
    .prepare('SELECT 1 FROM post_reposts WHERE user_id = ? AND post_id = ?')
    .get(userId, postId);

  if (existing) {
    db.prepare('DELETE FROM post_reposts WHERE user_id = ? AND post_id = ?').run(userId, postId);
  } else {
    db.prepare('INSERT INTO post_reposts (user_id, post_id, is_stitch) VALUES (?, ?, ?)').run(
      userId,
      postId,
      isStitch
    );
  }
  const updated = hydratePostRow(postId, userId);
  res.json({ post: updated });
});

router.post('/posts/:id/save', requireAuth, (req, res) => {
  const postId = String(req.params.id);
  const userId = req.auth!.userId;
  const db = getDb();

  const existing = db
    .prepare('SELECT 1 FROM saved_posts WHERE user_id = ? AND post_id = ?')
    .get(userId, postId);
  if (existing) {
    db.prepare('DELETE FROM saved_posts WHERE user_id = ? AND post_id = ?').run(userId, postId);
  } else {
    db.prepare('INSERT INTO saved_posts (user_id, post_id) VALUES (?, ?)').run(userId, postId);
  }
  const updated = hydratePostRow(postId, userId);
  res.json({ post: updated });
});

const commentSchema = z.object({
  content: z.string().trim().min(1).max(300),
  parentId: z.string().optional().nullable(),
});

router.post('/posts/:id/comments', requireAuth, requireActiveAccount, (req, res) => {
  const postId = String(req.params.id);
  const parsed = commentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Comment must be between 1 and 300 characters.' });
    return;
  }

  const db = getDb();
  const post = db.prepare('SELECT id, author_id, reply_policy FROM posts WHERE id = ?').get(postId) as
    | { id: string; author_id: string; reply_policy: string }
    | undefined;
  if (!post) {
    res.status(404).json({ error: 'Post not found.' });
    return;
  }

  const commentId = `c_${crypto.randomUUID().slice(0, 10)}`;
  const createdAt = new Date().toISOString();
  db.prepare(
    'INSERT INTO comments (id, post_id, parent_id, author_id, content, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(commentId, postId, parsed.data.parentId ?? null, req.auth!.userId, parsed.data.content, createdAt);

  if (post.author_id !== req.auth!.userId) {
    db.prepare(
      `INSERT INTO notifications (id, user_id, category, type, actor_id, title, body, target_route)
       VALUES (?, ?, 'SOCIAL', 'COMMENT', ?, ?, ?, ?)`
    ).run(
      `n_${crypto.randomUUID().slice(0, 10)}`,
      post.author_id,
      req.auth!.userId,
      `${req.auth!.displayName} commented`,
      parsed.data.content,
      `/post/${postId}`
    );
  }

  const author = getPublicUserSummary(req.auth!.userId);
  const comment: CommentDTO = {
    id: commentId,
    postId,
    parentId: parsed.data.parentId ?? null,
    author: author!,
    content: parsed.data.content,
    likesCount: 0,
    isLiked: false,
    createdAt,
    replies: [],
  };

  realtimeHub.broadcast({ type: 'COMMENT_ADDED', payload: { postId, comment } });
  res.status(201).json({ comment });
});

router.post('/comments/:id/like', requireAuth, (req, res) => {
  const commentId = String(req.params.id);
  const userId = req.auth!.userId;
  const db = getDb();

  const existing = db
    .prepare('SELECT 1 FROM comment_likes WHERE user_id = ? AND comment_id = ?')
    .get(userId, commentId);
  if (existing) {
    db.prepare('DELETE FROM comment_likes WHERE user_id = ? AND comment_id = ?').run(userId, commentId);
  } else {
    db.prepare('INSERT INTO comment_likes (user_id, comment_id) VALUES (?, ?)').run(userId, commentId);
  }
  const likesCount = (
    db.prepare('SELECT COUNT(*) as c FROM comment_likes WHERE comment_id = ?').get(commentId) as {
      c: number;
    }
  ).c;
  res.json({ commentId, likesCount, isLiked: !existing });
});

const reportSchema = z.object({
  targetType: z.enum(['POST', 'COMMENT', 'USER']),
  targetId: z.string().min(1),
  reason: z.string().trim().min(3).max(240),
});

router.post('/reports', requireAuth, (req, res) => {
  const parsed = reportSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid report payload.' });
    return;
  }
  const db = getDb();
  const id = `rep_${crypto.randomUUID().slice(0, 10)}`;
  db.prepare(
    'INSERT INTO reports (id, reporter_id, target_type, target_id, reason) VALUES (?, ?, ?, ?, ?)'
  ).run(id, req.auth!.userId, parsed.data.targetType, parsed.data.targetId, parsed.data.reason);
  res.status(201).json({ ok: true, reportId: id });
});

router.get('/profiles/:username', requireAuth, (req, res) => {
  const username = String(req.params.username).replace(/^@/, '');
  const db = getDb();
  const row = db.prepare('SELECT id FROM users WHERE username = ?').get(username) as
    | { id: string }
    | undefined;
  if (!row) {
    res.status(404).json({ error: 'Profile not found.' });
    return;
  }

  const profile = getFullUserProfile(row.id, req.auth!.userId);
  const postsRows = db
    .prepare(
      "SELECT id FROM posts WHERE author_id = ? AND moderation_status = 'VISIBLE' ORDER BY created_at DESC LIMIT 30"
    )
    .all(row.id) as { id: string }[];
  const likedRows = db
    .prepare(
      `SELECT p.id FROM post_likes pl
       JOIN posts p ON p.id = pl.post_id
       WHERE pl.user_id = ? AND p.moderation_status = 'VISIBLE'
       ORDER BY pl.created_at DESC LIMIT 30`
    )
    .all(row.id) as { id: string }[];
  const repliesRows = db
    .prepare(
      `SELECT c.id, c.content, c.created_at as createdAt, c.post_id as postId, p.content as postContent
       FROM comments c JOIN posts p ON p.id = c.post_id
       WHERE c.author_id = ? AND c.moderation_status = 'VISIBLE'
       ORDER BY c.created_at DESC LIMIT 30`
    )
    .all(row.id);

  res.json({
    profile,
    posts: postsRows.map((p) => hydratePostRow(p.id, req.auth!.userId)).filter(Boolean),
    likedPosts: likedRows.map((p) => hydratePostRow(p.id, req.auth!.userId)).filter(Boolean),
    replies: repliesRows,
  });
});

const uploadProfileMediaSchema = z.object({
  kind: z.enum(['avatar', 'cover']),
  dataUrl: z.string().min(20).max(7_000_000),
});

router.post(
  '/profiles/me/media',
  requireAuth,
  requireActiveAccount,
  rateLimit(25, 60_000),
  (req, res) => {
    const parsed = uploadProfileMediaSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid image upload payload.' });
      return;
    }

    const validated = parseAndValidateImageDataUrl(parsed.data.dataUrl, 5 * 1024 * 1024);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const db = getDb();
    const mediaId = `med_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    db.prepare(
      'INSERT INTO media_assets (id, user_id, kind, mime_type, data, byte_size) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(
      mediaId,
      req.auth!.userId,
      parsed.data.kind,
      validated.mimeType,
      validated.buffer,
      validated.buffer.length
    );

    res.status(201).json({
      id: mediaId,
      url: `/api/v1/media/${mediaId}`,
      mimeType: validated.mimeType,
    });
  }
);

router.post(
  '/profiles/me/media-upload',
  requireAuth,
  requireActiveAccount,
  rateLimit(25, 60_000),
  express.raw({
    type: [
      'image/jpeg',
      'image/jpg',
      'image/png',
      'image/webp',
      'image/gif',
      'video/mp4',
      'video/webm',
    ],
    limit: '10mb',
  }),
  (req, res) => {
    const kindParam = String(req.query.kind || '');
    if (kindParam !== 'avatar' && kindParam !== 'cover') {
      res.status(400).json({ error: 'Invalid media kind.' });
      return;
    }

    if (!Buffer.isBuffer(req.body)) {
      res.status(400).json({ error: 'Unsupported media file type.' });
      return;
    }

    const contentType = String(req.headers['content-type'] || '');
    const validated = parseAndValidateMediaBuffer(req.body, contentType, kindParam);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }

    const db = getDb();
    const mediaId = `med_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    db.prepare(
      'INSERT INTO media_assets (id, user_id, kind, mime_type, data, byte_size) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(
      mediaId,
      req.auth!.userId,
      kindParam,
      validated.mimeType,
      validated.buffer,
      validated.buffer.length
    );

    res.status(201).json({
      id: mediaId,
      url: `/api/v1/media/${mediaId}`,
      mimeType: validated.mimeType,
    });
  }
);

const ALLOWED_SERVED_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
]);

router.get('/media/:id', (req, res) => {
  const id = String(req.params.id || '');
  if (!/^med_[A-Za-z0-9_-]{6,48}$/.test(id)) {
    res.status(404).json({ error: 'Media not found.' });
    return;
  }

  const db = getDb();
  const row = db
    .prepare('SELECT mime_type, data FROM media_assets WHERE id = ?')
    .get(id) as { mime_type: string; data: Uint8Array } | undefined;

  if (!row || !ALLOWED_SERVED_MIMES.has(row.mime_type)) {
    res.status(404).json({ error: 'Media not found.' });
    return;
  }

  const buf = Buffer.from(row.data);
  const total = buf.length;

  res.setHeader('Content-Type', row.mime_type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');

  const rangeHeader = req.headers.range;
  if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
    const [startRaw, endRaw] = rangeHeader.replace('bytes=', '').split('-');
    const start = startRaw ? Number(startRaw) : 0;
    const end = endRaw ? Math.min(total - 1, Number(endRaw)) : total - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
      res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
      return;
    }
    const chunk = buf.subarray(start, end + 1);
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
    res.setHeader('Content-Length', String(chunk.length));
    res.send(chunk);
    return;
  }

  res.setHeader('Content-Length', String(total));
  res.send(buf);
});

const editProfileSchema = z.object({
  displayName: z.string().trim().min(2).max(50),
  bio: z.string().trim().max(200),
  categoryLabel: z.string().trim().max(40).optional(),
  timezone: z.string().trim().max(64).optional(),
  avatarUrl: z
    .string()
    .max(512)
    .nullable()
    .optional()
    .refine((val) => isAllowedProfileMediaUrl(val), 'Invalid profile photo URL.'),
  coverUrl: z
    .string()
    .max(512)
    .nullable()
    .optional()
    .refine((val) => isAllowedProfileMediaUrl(val), 'Invalid cover photo URL.'),
});

router.patch('/profiles/me', requireAuth, (req, res) => {
  const parsed = editProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid profile update.' });
    return;
  }
  const db = getDb();
  const userId = req.auth!.userId;
  const initials = parsed.data.displayName.slice(0, 1).toUpperCase();

  const current = db
    .prepare('SELECT avatar_url, cover_url, cover_mime_type FROM users WHERE id = ?')
    .get(userId) as
    | { avatar_url: string | null; cover_url: string | null; cover_mime_type: string | null }
    | undefined;

  const nextAvatarUrl =
    parsed.data.avatarUrl !== undefined ? parsed.data.avatarUrl : (current?.avatar_url ?? null);
  const nextCoverUrl =
    parsed.data.coverUrl !== undefined ? parsed.data.coverUrl : (current?.cover_url ?? null);

  let nextCoverMimeType = current?.cover_mime_type ?? null;
  if (parsed.data.coverUrl !== undefined) {
    if (!nextCoverUrl) {
      nextCoverMimeType = null;
    } else if (nextCoverUrl.startsWith('/api/v1/media/')) {
      const mediaId = nextCoverUrl.replace('/api/v1/media/', '');
      const mediaRow = db
        .prepare('SELECT mime_type FROM media_assets WHERE id = ? AND user_id = ?')
        .get(mediaId, userId) as { mime_type: string } | undefined;
      if (!mediaRow) {
        res.status(400).json({ error: 'Selected cover media was not found.' });
        return;
      }
      nextCoverMimeType = mediaRow.mime_type;
    } else {
      nextCoverMimeType = 'image/jpeg';
    }
  }

  db.prepare(
    `UPDATE users SET display_name = ?, avatar_initials = ?, bio = ?,
                      avatar_url = ?, cover_url = ?, cover_mime_type = ?,
                      category_label = COALESCE(?, category_label),
                      timezone = COALESCE(?, timezone)
     WHERE id = ?`
  ).run(
    parsed.data.displayName,
    initials,
    parsed.data.bio,
    nextAvatarUrl,
    nextCoverUrl,
    nextCoverMimeType,
    parsed.data.categoryLabel ?? null,
    parsed.data.timezone ?? null,
    userId
  );

  // Clean up superseded uploaded media assets owned by this user
  const cleanupOldMedia = (oldUrl: string | null | undefined, newUrl: string | null) => {
    if (oldUrl && oldUrl !== newUrl && oldUrl.startsWith('/api/v1/media/')) {
      const oldId = oldUrl.replace('/api/v1/media/', '');
      db.prepare('DELETE FROM media_assets WHERE id = ? AND user_id = ?').run(oldId, userId);
    }
  };
  if (parsed.data.avatarUrl !== undefined) {
    cleanupOldMedia(current?.avatar_url, nextAvatarUrl);
  }
  if (parsed.data.coverUrl !== undefined) {
    cleanupOldMedia(current?.cover_url, nextCoverUrl);
  }

  res.json({ profile: getFullUserProfile(userId, userId) });
});

router.post('/follows/:userId', requireAuth, (req, res) => {
  const targetId = String(req.params.userId);
  const viewerId = req.auth!.userId;
  if (targetId === viewerId) {
    res.status(400).json({ error: 'Cannot follow yourself.' });
    return;
  }

  const db = getDb();
  const existing = db
    .prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?')
    .get(viewerId, targetId);

  if (existing) {
    db.prepare('DELETE FROM follows WHERE follower_id = ? AND following_id = ?').run(
      viewerId,
      targetId
    );
  } else {
    withTransaction((tx) => {
      tx.prepare('INSERT OR IGNORE INTO follows (follower_id, following_id) VALUES (?, ?)').run(
        viewerId,
        targetId
      );
      tx.prepare(
        `INSERT INTO notifications (id, user_id, category, type, actor_id, title, body, target_route)
         VALUES (?, ?, 'SOCIAL', 'FOLLOW', ?, ?, 'Started following your streak journey.', ?)`
      ).run(
        `n_${crypto.randomUUID().slice(0, 10)}`,
        targetId,
        viewerId,
        `${req.auth!.displayName} followed you`,
        `/profile/${req.auth!.username}`
      );
    });
  }

  res.json({ isFollowing: !existing });
});

router.post('/blocks/:userId', requireAuth, (req, res) => {
  const targetId = String(req.params.userId);
  const viewerId = req.auth!.userId;
  const db = getDb();
  const existing = db
    .prepare('SELECT 1 FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?')
    .get(viewerId, targetId);
  if (existing) {
    db.prepare('DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?').run(
      viewerId,
      targetId
    );
  } else {
    db.prepare('INSERT OR IGNORE INTO user_blocks (blocker_id, blocked_id) VALUES (?, ?)').run(
      viewerId,
      targetId
    );
  }
  res.json({ isBlocked: !existing });
});

router.post('/mutes/:userId', requireAuth, (req, res) => {
  const targetId = String(req.params.userId);
  const viewerId = req.auth!.userId;
  const db = getDb();
  const existing = db
    .prepare('SELECT 1 FROM user_mutes WHERE muter_id = ? AND muted_id = ?')
    .get(viewerId, targetId);
  if (existing) {
    db.prepare('DELETE FROM user_mutes WHERE muter_id = ? AND muted_id = ?').run(
      viewerId,
      targetId
    );
  } else {
    db.prepare('INSERT OR IGNORE INTO user_mutes (muter_id, muted_id) VALUES (?, ?)').run(
      viewerId,
      targetId
    );
  }
  res.json({ isMuted: !existing });
});

router.get('/explore', requireAuth, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const db = getDb();
  const viewerId = req.auth!.userId;

  const allPosts = db
    .prepare("SELECT id, hashtags_json, content FROM posts WHERE moderation_status = 'VISIBLE'")
    .all() as { id: string; hashtags_json: string; content: string }[];

  const tagCounts = new Map<string, number>([
    ['#DailyMomentum', 18400],
    ['#OOTD', 12800],
    ['#BuildInPublic', 8200],
  ]);

  for (const p of allPosts) {
    const tags = JSON.parse(p.hashtags_json || '[]') as string[];
    for (const tag of tags) {
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
  }

  const trendingTopics = Array.from(tagCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .filter(([tag]) => (!q ? true : tag.toLowerCase().includes(q)))
    .slice(0, 6)
    .map(([tag, count], idx) => ({
      rank: String(idx + 1).padStart(2, '0'),
      tag,
      postsLabel: count >= 1000 ? `${(count / 1000).toFixed(1)}K posts` : `${count} posts`,
    }));

  const suggestedRaw = db
    .prepare(
      `SELECT id FROM users
       WHERE id != ? AND status = 'ACTIVE'
         AND (? = '' OR lower(username) LIKE ? OR lower(display_name) LIKE ? OR lower(category_label) LIKE ?)
       ORDER BY followers_seed DESC LIMIT 12`
    )
    .all(viewerId, q, `%${q}%`, `%${q}%`, `%${q}%`) as { id: string }[];

  const people = suggestedRaw
    .map((r) => {
      const summary = getPublicUserSummary(r.id);
      if (!summary) return null;
      const isFollowing = !!(
        db
          .prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?')
          .get(viewerId, r.id)
      );
      return { ...summary, isFollowing };
    })
    .filter(Boolean);

  const matchingPosts = q
    ? allPosts
        .filter(
          (p) =>
            p.content.toLowerCase().includes(q) ||
            p.hashtags_json.toLowerCase().includes(q)
        )
        .slice(0, 15)
        .map((p) => hydratePostRow(p.id, viewerId))
        .filter(Boolean)
    : [];

  res.json({ trendingTopics, people, matchingPosts });
});

export default router;
