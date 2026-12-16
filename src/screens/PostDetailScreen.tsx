import { useCallback, useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import type { CommentDTO, PostDTO } from '../shared/types';
import { apiFetch } from '../lib/api';
import { useNPostStore } from '../stores/useNPostStore';
import { AppShell } from '../components/layout/AppShell';
import { PostCard } from '../components/posts/PostCard';
import { RoleBadge, UserAvatar, VerifiedBadge } from '../components/badges/RoleBadge';

const INITIAL_COMMENT_WINDOW = 20;

function updateCommentLikeTree(
  list: CommentDTO[],
  commentId: string,
  liked: boolean
): CommentDTO[] {
  return list.map((c) => {
    if (c.id === commentId) {
      return {
        ...c,
        isLiked: liked,
        likesCount: Math.max(0, c.likesCount + (liked ? 1 : -1)),
      };
    }
    if (c.replies && c.replies.length > 0) {
      return { ...c, replies: updateCommentLikeTree(c.replies, commentId, liked) };
    }
    return c;
  });
}

export function PostDetailScreen({ postId }: { postId: string }) {
  const navigate = useNPostStore((s) => s.navigate);
  const showToast = useNPostStore((s) => s.showToast);
  const updateCachedPost = useNPostStore((s) => s.updateCachedPost);
  const [post, setPost] = useState<PostDTO | null>(null);
  const [comments, setComments] = useState<CommentDTO[]>([]);
  const [visibleCommentsCount, setVisibleCommentsCount] = useState(INITIAL_COMMENT_WINDOW);
  const [replyText, setReplyText] = useState('');
  const [replyTo, setReplyTo] = useState<{ id: string; username: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const loadPost = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ post?: PostDTO; comments?: CommentDTO[] }>(
        `/api/v1/posts/${postId}`
      );
      setPost(res.post ?? null);
      if (res.post) updateCachedPost(res.post);
      setComments(Array.isArray(res.comments) ? res.comments : []);
      setVisibleCommentsCount(INITIAL_COMMENT_WINDOW);
    } catch {
      showToast('Post not found.', 'error');
    } finally {
      setLoading(false);
    }
  }, [postId, showToast, updateCachedPost]);

  useEffect(() => {
    void loadPost();
  }, [loadPost]);

  const handleUpdatePost = useCallback(
    (updated: PostDTO) => {
      setPost(updated);
      updateCachedPost(updated);
    },
    [updateCachedPost]
  );

  const handleSubmitReply = async (e: React.FormEvent) => {
    e.preventDefault();
    const content = replyText.trim();
    if (!content || submitting) return;
    setSubmitting(true);
    try {
      await apiFetch(`/api/v1/posts/${postId}/comments`, {
        method: 'POST',
        body: JSON.stringify({ content, parentId: replyTo?.id ?? null }),
      });
      setReplyText('');
      setReplyTo(null);
      await loadPost();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to post reply.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const toggleCommentLike = useCallback(async (comment: CommentDTO) => {
    const nextLiked = !comment.isLiked;
    setComments((prev) => updateCommentLikeTree(prev, comment.id, nextLiked));
    try {
      await apiFetch(`/api/v1/comments/${comment.id}/like`, { method: 'POST' });
    } catch {
      setComments((prev) => updateCommentLikeTree(prev, comment.id, comment.isLiked));
    }
  }, []);

  const renderComment = (c: CommentDTO, depth = 0) => (
    <div
      key={c.id}
      className={
        depth > 0
          ? 'ml-9 mt-3 pl-3 border-l border-white/10'
          : 'npost-feed-item py-3.5 border-b border-white/[0.06]'
      }
    >
      <div className="flex items-start gap-2.5">
        <button
          type="button"
          onClick={() => navigate(`/profile/${c.author.username}`)}
          className="shrink-0 rounded-full"
        >
          <UserAvatar user={c.author} size="sm" />
        </button>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => navigate(`/profile/${c.author.username}`)}
              className="text-xs font-semibold text-white hover:underline"
            >
              {c.author.displayName}
            </button>
            <VerifiedBadge
              telegramVerified={c.author.telegramVerified}
              isPremium={c.author.isPremium}
            />
            <RoleBadge role={c.author.role} />
            <span className="text-[11px] text-[#706B80]">
              · {new Date(c.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
          </div>
          <p className="text-sm text-white/90 mt-1 leading-relaxed">{c.content}</p>
          <div className="mt-1.5 flex items-center gap-4 text-xs text-[#706B80]">
            <button
              type="button"
              onClick={() => setReplyTo({ id: c.id, username: c.author.username })}
              className="hover:text-[#B14AFF]"
            >
              Reply
            </button>
            <button
              type="button"
              onClick={() => toggleCommentLike(c)}
              className={`tabular-nums ${c.isLiked ? 'text-rose-400' : 'hover:text-white'}`}
            >
              {c.likesCount} likes
            </button>
          </div>
        </div>
      </div>
      {c.replies && c.replies.length > 0 && (
        <div className="space-y-1">{c.replies.map((r) => renderComment(r, depth + 1))}</div>
      )}
    </div>
  );

  const visibleComments = comments.slice(0, visibleCommentsCount);

  return (
    <AppShell title="Post" showBack>
      {loading ? (
        <div className="p-6 text-sm text-[#A5A0B5]">Loading moment...</div>
      ) : !post ? (
        <div className="p-6 text-sm text-[#A5A0B5]">Post unavailable.</div>
      ) : (
        <div className="pb-24">
          <PostCard post={post} onUpdate={handleUpdatePost} />

          <div className="px-4 pt-4">
            <h2 className="text-xs font-semibold tracking-wider uppercase text-[#706B80] mb-2">
              Comments ({post.commentsCount})
            </h2>
            {comments.length === 0 ? (
              <p className="text-sm text-[#706B80] py-6">
                No comments yet. Start the conversation below.
              </p>
            ) : (
              <>
                <div>{visibleComments.map((c) => renderComment(c))}</div>
                {comments.length > visibleCommentsCount && (
                  <div className="py-4 text-center">
                    <button
                      type="button"
                      onClick={() => setVisibleCommentsCount((n) => n + INITIAL_COMMENT_WINDOW)}
                      className="px-4 py-2 rounded-xl bg-[#181525] border border-white/10 text-xs font-medium text-[#A5A0B5] hover:text-white"
                    >
                      Show more comments ({comments.length - visibleCommentsCount} remaining)
                    </button>
                  </div>
                )}
              </>
            )}
          </div>

          <form
            onSubmit={handleSubmitReply}
            className="fixed bottom-16 lg:bottom-0 left-0 right-0 lg:left-64 xl:right-80 bg-[#12101C]/95 backdrop-blur-md border-t border-white/[0.08] px-4 py-3 z-30"
          >
            {replyTo && (
              <div className="flex items-center justify-between text-xs text-[#B14AFF] mb-1.5">
                <span>Replying to @{replyTo.username}</span>
                <button type="button" onClick={() => setReplyTo(null)} className="text-[#A5A0B5]">
                  Cancel
                </button>
              </div>
            )}
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                placeholder="Write a reply…"
                maxLength={300}
                className="flex-1 bg-[#181525] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white placeholder-[#706B80] focus:outline-none focus:border-[#B14AFF]"
              />
              <button
                type="submit"
                disabled={!replyText.trim() || submitting}
                aria-label="Send reply"
                className="w-11 h-11 rounded-xl npost-gradient disabled:opacity-40 flex items-center justify-center text-white shrink-0"
              >
                <Send className="w-4 h-4" />
              </button>
            </div>
          </form>
        </div>
      )}
    </AppShell>
  );
}
