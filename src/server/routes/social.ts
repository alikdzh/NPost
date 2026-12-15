import crypto from 'node:crypto';
import express, { Router } from 'express';
import { z } from 'zod';
import { getCollections, isDuplicateKeyError, toNodeBuffer, toStorageBinary } from '../db/database';
import { escapeMongoRegex } from '../db/config';
import { getFullUserProfile, getPublicUserSummary, hydratePostRow } from '../db/queries';
import { validateAndNormalizeUsername } from '../core/rbac';
import { asyncHandler, rateLimit, requireActiveAccount, requireAuth } from '../middleware/auth';
import {
  isAllowedProfileMediaUrl,
  parseAndValidateImageDataUrl,
  parseAndValidateMediaBuffer,
} from '../core/mediaValidation';
import { realtimeHub } from '../ws';
import {
  buildFollowedNewPostNotificationContent,
  dispatchNotification,
  dispatchNotificationsBatch,
  filterFollowerNotificationRecipients,
} from '../core/notifications';
import { getPlatformConfig } from '../core/platformConfig';
import type { CommentDTO, UserSearchResultDTO } from '../../shared/types';

const router = Router();

router.get(
  '/posts',
  requireAuth,
  asyncHandler(async (req, res) => {
    const feed = String(req.query.feed || 'for_you');
    const cursor = req.query.cursor ? String(req.query.cursor) : null;
    const limit = Math.min(30, Math.max(5, Number(req.query.limit || 15)));
    const viewerId = req.auth!.userId;
    const db = await getCollections();

    const [blockedDocs, mutedDocs, followDocs] = await Promise.all([
      db.user_blocks.find({ blockerId: viewerId }).toArray(),
      db.user_mutes.find({ muterId: viewerId }).toArray(),
      feed === 'following' ? db.follows.find({ followerId: viewerId }).toArray() : Promise.resolve([]),
    ]);

    const excludedIds = Array.from(
      new Set([...blockedDocs.map((d) => d.blockedId), ...mutedDocs.map((d) => d.mutedId)])
    );

    const filter: Record<string, unknown> = { moderationStatus: 'VISIBLE' };

    if (feed === 'following') {
      const allowedSet = new Set([viewerId, ...followDocs.map((f) => f.followingId)]);
      for (const ex of excludedIds) allowedSet.delete(ex);
      filter.authorId = { $in: Array.from(allowedSet) };
      filter.isAnonymous = { $ne: true };
    } else if (excludedIds.length > 0) {
      filter.authorId = { $nin: excludedIds };
    }

    if (cursor && feed !== 'trending') {
      filter.createdAt = { $lt: cursor };
    }

    let selectedIds: { id: string; createdAt: string }[] = [];

    if (feed === 'trending') {
      const candidatePosts = await db.posts.find(filter).sort({ createdAt: -1 }).limit(80).toArray();
      const postIds = candidatePosts.map((p) => p._id);
      const [likes, comments] =
        postIds.length > 0
          ? await Promise.all([
              db.post_likes.find({ postId: { $in: postIds } }).toArray(),
              db.comments.find({ postId: { $in: postIds }, moderationStatus: 'VISIBLE' }).toArray(),
            ])
          : [[], []];

      const likeCountMap = new Map<string, number>();
      for (const l of likes) likeCountMap.set(l.postId, (likeCountMap.get(l.postId) ?? 0) + 1);
      const commentCountMap = new Map<string, number>();
      for (const c of comments) commentCountMap.set(c.postId, (commentCountMap.get(c.postId) ?? 0) + 1);

      selectedIds = candidatePosts
        .map((p) => ({
          id: p._id,
          createdAt: p.createdAt,
          score:
            p.viewsCount +
            (likeCountMap.get(p._id) ?? 0) * 15 +
            (commentCountMap.get(p._id) ?? 0) * 20,
        }))
        .sort((a, b) => b.score - a.score || b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit)
        .map(({ id, createdAt }) => ({ id, createdAt }));
    } else {
      const rows = await db.posts.find(filter).sort({ createdAt: -1 }).limit(limit).toArray();
      selectedIds = rows.map((r) => ({ id: r._id, createdAt: r.createdAt }));
    }

    const hydrated = await Promise.all(selectedIds.map((r) => hydratePostRow(r.id, viewerId)));
    const posts = hydrated.filter((p): p is NonNullable<typeof p> => Boolean(p));
    const nextCursor =
      selectedIds.length === limit ? selectedIds[selectedIds.length - 1].createdAt : null;

    res.json({ posts, nextCursor });
  })
);

const createPostSchema = z.object({
  content: z
    .string()
    .trim()
    .min(1, 'Post content cannot be empty.')
    .max(2000, 'Max 2000 characters.'),
  hashtags: z.array(z.string().max(40)).max(8).optional(),
  mediaUrls: z
    .array(
      z
        .string()
        .max(2_000_000)
        .refine(
          (val) =>
            val.startsWith('data:image/') || val.startsWith('card://') || val.startsWith('/'),
          'Invalid media format.'
        )
    )
    .max(4)
    .optional(),
  replyPolicy: z.enum(['EVERYONE', 'FOLLOWERS', 'MENTIONED']).default('EVERYONE'),
  quotedPostId: z.string().optional(),
  isAnonymous: z.boolean().optional().default(false),
});

router.post(
  '/posts',
  requireAuth,
  requireActiveAccount,
  rateLimit(20, 60_000),
  asyncHandler(async (req, res) => {
    const parsed = createPostSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid post data.' });
      return;
    }

    const config = await getPlatformConfig();
    if (config.maintenance_mode && req.auth!.role === 'USER') {
      res.status(503).json({ error: 'NPost is temporarily in maintenance mode.' });
      return;
    }
    if (parsed.data.isAnonymous && !config.allow_anonymous_posts) {
      res.status(403).json({ error: 'Anonymous posting is currently disabled by administrator.' });
      return;
    }
    if (parsed.data.content.length > config.max_post_length) {
      res.status(400).json({
        error: `Max ${config.max_post_length} characters allowed.`,
      });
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
    const db = await getCollections();

    await db.posts.insertOne({
      _id: postId,
      authorId: req.auth!.userId,
      content: parsed.data.content,
      hashtags: mergedTags,
      mediaUrls: parsed.data.mediaUrls ?? [],
      replyPolicy: parsed.data.replyPolicy,
      quotedPostId: parsed.data.quotedPostId ?? null,
      isAnonymous: Boolean(parsed.data.isAnonymous),
      viewsCount: 1,
      moderationStatus: 'VISIBLE',
      moderationReason: null,
      createdAt: nowIso,
    });

    const post = await hydratePostRow(postId, req.auth!.userId);
    realtimeHub.broadcast({ type: 'POST_CREATED', payload: post });

    if (!parsed.data.isAnonymous) {
      const authorId = req.auth!.userId;
      const [followers, blockers, muters] = await Promise.all([
        db.follows.find({ followingId: authorId }).toArray(),
        db.user_blocks.find({ blockedId: authorId }).toArray(),
        db.user_mutes.find({ mutedId: authorId }).toArray(),
      ]);

      const recipientIds = filterFollowerNotificationRecipients({
        authorId,
        isAnonymous: false,
        followerIds: followers.map((f) => f.followerId),
        blockedByUserIds: blockers.map((b) => b.blockerId),
        mutedByUserIds: muters.map((m) => m.muterId),
      });

      if (recipientIds.length > 0) {
        const postCopy = buildFollowedNewPostNotificationContent({
          authorDisplayName: req.auth!.displayName,
          authorUsername: req.auth!.username,
          postContent: parsed.data.content,
          postId,
          hasMedia: (parsed.data.mediaUrls?.length ?? 0) > 0,
        });
        await dispatchNotificationsBatch(
          recipientIds.map((followerId) => ({
            userId: followerId,
            category: 'SOCIAL',
            type: 'FOLLOWED_NEW_POST',
            actorId: authorId,
            title: postCopy.title,
            body: postCopy.body,
            targetRoute: postCopy.targetRoute,
            createdAt: nowIso,
          }))
        ).catch(() => undefined);
      }
    }

    res.status(201).json({ post });
  })
);

router.get(
  '/posts/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const postId = String(req.params.id);
    const viewerId = req.auth!.userId;
    const db = await getCollections();

    await db.posts.updateOne({ _id: postId }, { $inc: { viewsCount: 1 } });
    const post = await hydratePostRow(postId, viewerId);
    if (!post || post.moderationStatus === 'REMOVED') {
      res.status(404).json({ error: 'Post not found.' });
      return;
    }

    const rawComments = await db.comments
      .find({ postId, moderationStatus: 'VISIBLE' })
      .sort({ createdAt: 1 })
      .toArray();

    const commentIds = rawComments.map((c) => c._id);
    const allCommentLikes =
      commentIds.length > 0
        ? await db.comment_likes.find({ commentId: { $in: commentIds } }).toArray()
        : [];

    const likesByComment = new Map<string, number>();
    const likedByViewer = new Set<string>();
    for (const cl of allCommentLikes) {
      likesByComment.set(cl.commentId, (likesByComment.get(cl.commentId) ?? 0) + 1);
      if (cl.userId === viewerId) likedByViewer.add(cl.commentId);
    }

    const byId = new Map<string, CommentDTO>();
    const roots: CommentDTO[] = [];

    for (const r of rawComments) {
      const author = await getPublicUserSummary(r.authorId);
      if (!author) continue;
      const node: CommentDTO = {
        id: r._id,
        postId: r.postId,
        parentId: r.parentId,
        author,
        content: r.content,
        likesCount: likesByComment.get(r._id) ?? 0,
        isLiked: likedByViewer.has(r._id),
        createdAt: r.createdAt,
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
  })
);

router.post(
  '/posts/:id/like',
  requireAuth,
  asyncHandler(async (req, res) => {
    const postId = String(req.params.id);
    const userId = req.auth!.userId;
    const db = await getCollections();

    const post = await db.posts.findOne({ _id: postId });
    if (!post) {
      res.status(404).json({ error: 'Post not found.' });
      return;
    }

    const likeId = `${userId}__${postId}`;
    const existing = await db.post_likes.findOne({ _id: likeId });

    if (existing) {
      await db.post_likes.deleteOne({ _id: likeId });
    } else {
      const nowIso = new Date().toISOString();
      await db.post_likes.insertOne({
        _id: likeId,
        userId,
        postId,
        createdAt: nowIso,
      });
      if (post.authorId !== userId) {
        await dispatchNotification({
          userId: post.authorId,
          category: 'SOCIAL',
          type: 'LIKE',
          actorId: userId,
          title: `${req.auth!.displayName} liked your post`,
          body: 'Liked your moment on NPost.',
          targetRoute: `/post/${postId}`,
          createdAt: nowIso,
        });
      }
    }

    const updated = await hydratePostRow(postId, userId);
    res.json({ post: updated });
  })
);

router.post(
  '/posts/:id/repost',
  requireAuth,
  requireActiveAccount,
  asyncHandler(async (req, res) => {
    const postId = String(req.params.id);
    const userId = req.auth!.userId;
    const isStitch = Boolean(req.body?.isStitch);
    const db = await getCollections();

    const repostId = `${userId}__${postId}`;
    const existing = await db.post_reposts.findOne({ _id: repostId });

    if (existing) {
      await db.post_reposts.deleteOne({ _id: repostId });
    } else {
      await db.post_reposts.insertOne({
        _id: repostId,
        userId,
        postId,
        isStitch,
        createdAt: new Date().toISOString(),
      });
    }
    const updated = await hydratePostRow(postId, userId);
    res.json({ post: updated });
  })
);

router.post(
  '/posts/:id/save',
  requireAuth,
  asyncHandler(async (req, res) => {
    const postId = String(req.params.id);
    const userId = req.auth!.userId;
    const db = await getCollections();

    const saveId = `${userId}__${postId}`;
    const existing = await db.saved_posts.findOne({ _id: saveId });
    if (existing) {
      await db.saved_posts.deleteOne({ _id: saveId });
    } else {
      await db.saved_posts.insertOne({
        _id: saveId,
        userId,
        postId,
        createdAt: new Date().toISOString(),
      });
    }
    const updated = await hydratePostRow(postId, userId);
    res.json({ post: updated });
  })
);

const commentSchema = z.object({
  content: z.string().trim().min(1).max(300),
  parentId: z.string().optional().nullable(),
});

router.post(
  '/posts/:id/comments',
  requireAuth,
  requireActiveAccount,
  asyncHandler(async (req, res) => {
    const postId = String(req.params.id);
    const parsed = commentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Comment must be between 1 and 300 characters.' });
      return;
    }

    const db = await getCollections();
    const post = await db.posts.findOne({ _id: postId });
    if (!post) {
      res.status(404).json({ error: 'Post not found.' });
      return;
    }

    const commentId = `c_${crypto.randomUUID().slice(0, 10)}`;
    const createdAt = new Date().toISOString();
    await db.comments.insertOne({
      _id: commentId,
      postId,
      parentId: parsed.data.parentId ?? null,
      authorId: req.auth!.userId,
      content: parsed.data.content,
      moderationStatus: 'VISIBLE',
      createdAt,
    });

    if (post.authorId !== req.auth!.userId) {
      await dispatchNotification({
        userId: post.authorId,
        category: 'SOCIAL',
        type: 'COMMENT',
        actorId: req.auth!.userId,
        title: `${req.auth!.displayName} commented`,
        body: parsed.data.content,
        targetRoute: `/post/${postId}`,
        createdAt,
      });
    }

    const author = await getPublicUserSummary(req.auth!.userId);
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
  })
);

router.post(
  '/comments/:id/like',
  requireAuth,
  asyncHandler(async (req, res) => {
    const commentId = String(req.params.id);
    const userId = req.auth!.userId;
    const db = await getCollections();

    const likeId = `${userId}__${commentId}`;
    const existing = await db.comment_likes.findOne({ _id: likeId });
    if (existing) {
      await db.comment_likes.deleteOne({ _id: likeId });
    } else {
      await db.comment_likes.insertOne({
        _id: likeId,
        userId,
        commentId,
        createdAt: new Date().toISOString(),
      });
    }
    const likesCount = await db.comment_likes.countDocuments({ commentId });
    res.json({ commentId, likesCount, isLiked: !existing });
  })
);

const reportSchema = z.object({
  targetType: z.enum(['POST', 'COMMENT', 'USER']),
  targetId: z.string().min(1),
  reason: z.string().trim().min(3).max(240),
});

router.post(
  '/reports',
  requireAuth,
  asyncHandler(async (req, res) => {
    const parsed = reportSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid report payload.' });
      return;
    }
    const db = await getCollections();
    const id = `rep_${crypto.randomUUID().slice(0, 10)}`;
    await db.reports.insertOne({
      _id: id,
      reporterId: req.auth!.userId,
      targetType: parsed.data.targetType,
      targetId: parsed.data.targetId,
      reason: parsed.data.reason,
      status: 'PENDING',
      reviewedBy: null,
      resolutionNote: null,
      createdAt: new Date().toISOString(),
      resolvedAt: null,
    });
    res.status(201).json({ ok: true, reportId: id });
  })
);

router.get(
  '/profiles/:username',
  requireAuth,
  asyncHandler(async (req, res) => {
    const username = String(req.params.username).replace(/^@/, '').toLowerCase();
    const db = await getCollections();
    const user = await db.users.findOne({ username });
    if (!user) {
      res.status(404).json({ error: 'Profile not found.' });
      return;
    }

    const [profile, postsRows, likedDocs, commentRows] = await Promise.all([
      getFullUserProfile(user._id, req.auth!.userId),
      db.posts
        .find({ authorId: user._id, moderationStatus: 'VISIBLE', isAnonymous: { $ne: true } })
        .sort({ createdAt: -1 })
        .limit(30)
        .toArray(),
      db.post_likes.find({ userId: user._id }).sort({ createdAt: -1 }).limit(30).toArray(),
      db.comments
        .find({ authorId: user._id, moderationStatus: 'VISIBLE' })
        .sort({ createdAt: -1 })
        .limit(30)
        .toArray(),
    ]);

    const likedPostDocs =
      likedDocs.length > 0
        ? await db.posts
            .find({ _id: { $in: likedDocs.map((l) => l.postId) }, moderationStatus: 'VISIBLE' })
            .toArray()
        : [];
    const likedPostSet = new Set(likedPostDocs.map((p) => p._id));
    const orderedLikedIds = likedDocs.map((l) => l.postId).filter((id) => likedPostSet.has(id));

    const commentedPostIds = Array.from(new Set(commentRows.map((c) => c.postId)));
    const commentedPosts =
      commentedPostIds.length > 0
        ? await db.posts.find({ _id: { $in: commentedPostIds } }).toArray()
        : [];
    const postContentMap = new Map(commentedPosts.map((p) => [p._id, p.content]));

    const [hydratedPosts, hydratedLiked] = await Promise.all([
      Promise.all(postsRows.map((p) => hydratePostRow(p._id, req.auth!.userId))),
      Promise.all(orderedLikedIds.map((id) => hydratePostRow(id, req.auth!.userId))),
    ]);

    res.json({
      profile,
      posts: hydratedPosts.filter(Boolean),
      likedPosts: hydratedLiked.filter(Boolean),
      replies: commentRows.map((c) => ({
        id: c._id,
        content: c.content,
        createdAt: c.createdAt,
        postId: c.postId,
        postContent: postContentMap.get(c.postId) ?? '',
      })),
    });
  })
);

const uploadProfileMediaSchema = z.object({
  kind: z.enum(['avatar', 'cover']),
  dataUrl: z.string().min(20).max(7_000_000),
});

router.post(
  '/profiles/me/media',
  requireAuth,
  requireActiveAccount,
  rateLimit(25, 60_000),
  asyncHandler(async (req, res) => {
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

    const db = await getCollections();
    const mediaId = `med_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    await db.media_assets.insertOne({
      _id: mediaId,
      userId: req.auth!.userId,
      kind: parsed.data.kind,
      mimeType: validated.mimeType,
      data: toStorageBinary(validated.buffer),
      byteSize: validated.buffer.length,
      createdAt: new Date().toISOString(),
    });

    res.status(201).json({
      id: mediaId,
      url: `/api/v1/media/${mediaId}`,
      mimeType: validated.mimeType,
    });
  })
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
  asyncHandler(async (req, res) => {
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

    const db = await getCollections();
    const mediaId = `med_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    await db.media_assets.insertOne({
      _id: mediaId,
      userId: req.auth!.userId,
      kind: kindParam,
      mimeType: validated.mimeType,
      data: toStorageBinary(validated.buffer),
      byteSize: validated.buffer.length,
      createdAt: new Date().toISOString(),
    });

    res.status(201).json({
      id: mediaId,
      url: `/api/v1/media/${mediaId}`,
      mimeType: validated.mimeType,
    });
  })
);

const ALLOWED_SERVED_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
]);

router.get(
  '/media/:id',
  asyncHandler(async (req, res) => {
    const id = String(req.params.id || '');
    if (!/^med_[A-Za-z0-9_-]{6,48}$/.test(id)) {
      res.status(404).json({ error: 'Media not found.' });
      return;
    }

    const db = await getCollections();
    const row = await db.media_assets.findOne({ _id: id });

    if (!row || !ALLOWED_SERVED_MIMES.has(row.mimeType)) {
      res.status(404).json({ error: 'Media not found.' });
      return;
    }

    const buf = toNodeBuffer(row.data);
    const total = buf.length;

    res.setHeader('Content-Type', row.mimeType);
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
  })
);

const editProfileSchema = z.object({
  username: z.string().trim().min(1).max(30).optional(),
  displayName: z.string().trim().min(2).max(50).optional(),
  bio: z.string().trim().max(200).optional(),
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

router.patch(
  '/profiles/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const parsed = editProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid profile update.' });
      return;
    }
    const db = await getCollections();
    const userId = req.auth!.userId;
    const current = await db.users.findOne({ _id: userId });
    if (!current) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    let nextUsername = current.username;
    if (parsed.data.username !== undefined) {
      const checkedUsername = validateAndNormalizeUsername(parsed.data.username);
      if (!checkedUsername.ok) {
        res.status(400).json({ error: checkedUsername.error });
        return;
      }
      if (checkedUsername.username !== current.username) {
        const collision = await db.users.findOne({
          username: checkedUsername.username,
          _id: { $ne: userId },
        });
        if (collision) {
          res.status(409).json({ error: 'Username is already taken.' });
          return;
        }
        nextUsername = checkedUsername.username;
      }
    }

    const nextDisplayName =
      parsed.data.displayName !== undefined ? parsed.data.displayName : current.displayName;
    const initials = nextDisplayName.slice(0, 1).toUpperCase() || current.avatarInitials;
    const nextBio = parsed.data.bio !== undefined ? parsed.data.bio : current.bio;

    const nextAvatarUrl =
      parsed.data.avatarUrl !== undefined ? parsed.data.avatarUrl : (current.avatarUrl ?? null);
    const nextCoverUrl =
      parsed.data.coverUrl !== undefined ? parsed.data.coverUrl : (current.coverUrl ?? null);

    let nextCoverMimeType = current.coverMimeType ?? null;
    if (parsed.data.coverUrl !== undefined) {
      if (!nextCoverUrl) {
        nextCoverMimeType = null;
      } else if (nextCoverUrl.startsWith('/api/v1/media/')) {
        const mediaId = nextCoverUrl.replace('/api/v1/media/', '');
        const mediaRow = await db.media_assets.findOne({ _id: mediaId, userId });
        if (!mediaRow) {
          res.status(400).json({ error: 'Selected cover media was not found.' });
          return;
        }
        nextCoverMimeType = mediaRow.mimeType;
      } else {
        nextCoverMimeType = 'image/jpeg';
      }
    }

    const updateSet: Record<string, unknown> = {
      username: nextUsername,
      displayName: nextDisplayName,
      avatarInitials: initials,
      bio: nextBio,
      avatarUrl: nextAvatarUrl,
      coverUrl: nextCoverUrl,
      coverMimeType: nextCoverMimeType,
    };
    if (parsed.data.categoryLabel !== undefined) {
      updateSet.categoryLabel = parsed.data.categoryLabel;
    }
    if (parsed.data.timezone !== undefined) {
      updateSet.timezone = parsed.data.timezone;
    }

    try {
      await db.users.updateOne({ _id: userId }, { $set: updateSet });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        res.status(409).json({ error: 'Username is already taken.' });
        return;
      }
      throw err;
    }

    const cleanupOldMedia = async (
      oldUrl: string | null | undefined,
      newUrl: string | null
    ) => {
      if (oldUrl && oldUrl !== newUrl && oldUrl.startsWith('/api/v1/media/')) {
        const oldId = oldUrl.replace('/api/v1/media/', '');
        await db.media_assets.deleteOne({ _id: oldId, userId });
      }
    };
    if (parsed.data.avatarUrl !== undefined) {
      await cleanupOldMedia(current.avatarUrl, nextAvatarUrl);
    }
    if (parsed.data.coverUrl !== undefined) {
      await cleanupOldMedia(current.coverUrl, nextCoverUrl);
    }

    res.json({ profile: await getFullUserProfile(userId, userId) });
  })
);

router.post(
  '/follows/:userId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const targetId = String(req.params.userId);
    const viewerId = req.auth!.userId;
    if (targetId === viewerId) {
      res.status(400).json({ error: 'Cannot follow yourself.' });
      return;
    }

    const db = await getCollections();
    const followId = `${viewerId}__${targetId}`;
    const existing = await db.follows.findOne({ _id: followId });

    if (existing) {
      await db.follows.deleteOne({ _id: followId });
    } else {
      const nowIso = new Date().toISOString();
      await db.follows.updateOne(
        { _id: followId },
        { $setOnInsert: { _id: followId, followerId: viewerId, followingId: targetId, createdAt: nowIso } },
        { upsert: true }
      );
      await dispatchNotification({
        userId: targetId,
        category: 'SOCIAL',
        type: 'FOLLOW',
        actorId: viewerId,
        title: `${req.auth!.displayName} followed you`,
        body: 'Started following your streak journey.',
        targetRoute: `/profile/${req.auth!.username}`,
        createdAt: nowIso,
      });
    }

    res.json({ isFollowing: !existing });
  })
);

router.post(
  '/blocks/:userId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const targetId = String(req.params.userId);
    const viewerId = req.auth!.userId;
    const db = await getCollections();
    const blockId = `${viewerId}__${targetId}`;
    const existing = await db.user_blocks.findOne({ _id: blockId });
    if (existing) {
      await db.user_blocks.deleteOne({ _id: blockId });
    } else {
      await db.user_blocks.updateOne(
        { _id: blockId },
        {
          $setOnInsert: {
            _id: blockId,
            blockerId: viewerId,
            blockedId: targetId,
            createdAt: new Date().toISOString(),
          },
        },
        { upsert: true }
      );
    }
    res.json({ isBlocked: !existing });
  })
);

router.post(
  '/mutes/:userId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const targetId = String(req.params.userId);
    const viewerId = req.auth!.userId;
    const db = await getCollections();
    const muteId = `${viewerId}__${targetId}`;
    const existing = await db.user_mutes.findOne({ _id: muteId });
    if (existing) {
      await db.user_mutes.deleteOne({ _id: muteId });
    } else {
      await db.user_mutes.updateOne(
        { _id: muteId },
        {
          $setOnInsert: {
            _id: muteId,
            muterId: viewerId,
            mutedId: targetId,
            createdAt: new Date().toISOString(),
          },
        },
        { upsert: true }
      );
    }
    res.json({ isMuted: !existing });
  })
);

router.get(
  '/explore',
  requireAuth,
  asyncHandler(async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 80);
    const qLower = q.toLowerCase();
    const db = await getCollections();
    const viewerId = req.auth!.userId;

    const allPosts = await db.posts.find({ moderationStatus: 'VISIBLE' }).toArray();

    const tagCounts = new Map<string, number>();

    for (const p of allPosts) {
      for (const tag of p.hashtags ?? []) {
        tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      }
    }

    const trendingTopics = Array.from(tagCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .filter(([tag]) => (!qLower ? true : tag.toLowerCase().includes(qLower)))
      .slice(0, 6)
      .map(([tag, count], idx) => ({
        rank: String(idx + 1).padStart(2, '0'),
        tag,
        postsLabel: count >= 1000 ? `${(count / 1000).toFixed(1)}K posts` : `${count} posts`,
      }));

    const userFilter: Record<string, unknown> = {
      _id: { $ne: viewerId },
      status: 'ACTIVE',
    };
    if (q) {
      const cleanQ = q.replace(/^@+/, '').trim() || q;
      const safeRegex = escapeMongoRegex(cleanQ);
      userFilter.$or = [
        { _id: cleanQ },
        { telegramId: { $regex: safeRegex, $options: 'i' } },
        { username: { $regex: safeRegex, $options: 'i' } },
        { displayName: { $regex: safeRegex, $options: 'i' } },
        { categoryLabel: { $regex: safeRegex, $options: 'i' } },
      ];
    }

    const [suggestedUsers, viewerFollows] = await Promise.all([
      db.users.find(userFilter).sort({ followersSeed: -1 }).limit(12).toArray(),
      db.follows.find({ followerId: viewerId }).toArray(),
    ]);
    const followingSet = new Set(viewerFollows.map((f) => f.followingId));

    const people = (
      await Promise.all(
        suggestedUsers.map(async (u) => {
          const summary = await getPublicUserSummary(u._id);
          if (!summary) return null;
          return { ...summary, isFollowing: followingSet.has(u._id) };
        })
      )
    ).filter(Boolean);

    const matchingPosts = qLower
      ? (
          await Promise.all(
            allPosts
              .filter(
                (p) =>
                  p.content.toLowerCase().includes(qLower) ||
                  p.hashtags.some((t) => t.toLowerCase().includes(qLower))
              )
              .slice(0, 15)
              .map((p) => hydratePostRow(p._id, viewerId))
          )
        ).filter(Boolean)
      : [];

    res.json({ trendingTopics, people, matchingPosts });
  })
);

router.get(
  '/users/search',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rawQ = String(req.query.q || '').trim().slice(0, 80);
    const q = rawQ.replace(/^@+/, '').trim();
    const limit = Math.min(30, Math.max(1, Number(req.query.limit || 20)));
    const viewerId = req.auth!.userId;
    const db = await getCollections();

    const [blockedByMe, blockedMe] = await Promise.all([
      db.user_blocks.find({ blockerId: viewerId }).toArray(),
      db.user_blocks.find({ blockedId: viewerId }).toArray(),
    ]);
    const excludedIds = Array.from(
      new Set([
        viewerId,
        ...blockedByMe.map((b) => b.blockedId),
        ...blockedMe.map((b) => b.blockerId),
      ])
    );

    const filter: Record<string, unknown> = {
      _id: { $nin: excludedIds },
      status: 'ACTIVE',
    };

    if (q) {
      const safeRegex = escapeMongoRegex(q);
      filter.$or = [
        { _id: q },
        { telegramId: { $regex: safeRegex, $options: 'i' } },
        { username: { $regex: safeRegex, $options: 'i' } },
        { displayName: { $regex: safeRegex, $options: 'i' } },
      ];
    }

    const matchedUsers = await db.users
      .find(filter)
      .sort({ currentStreakDays: -1, createdAt: -1 })
      .limit(limit)
      .toArray();

    const users = (
      await Promise.all(
        matchedUsers.map(async (u): Promise<UserSearchResultDTO | null> => {
          const summary = await getPublicUserSummary(u._id);
          if (!summary) return null;
          return {
            ...summary,
            telegramId: u.telegramId,
          };
        })
      )
    ).filter((u): u is UserSearchResultDTO => u !== null);

    res.json({ users });
  })
);

export default router;
