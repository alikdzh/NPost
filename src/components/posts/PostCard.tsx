import { lazy, memo, Suspense, useCallback, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Bookmark,
  EyeOff,
  Flag,
  Gift,
  Heart,
  ImageDown,
  MessageCircle,
  MoreHorizontal,
  Repeat2,
  Share2,
  Sparkles,
  VolumeX,
} from 'lucide-react';
import type { PostDTO } from '../../shared/types';
import { apiFetch } from '../../lib/api';
import { useNPostStore } from '../../stores/useNPostStore';
import { RoleBadge, UserAvatar, VerifiedBadge } from '../badges/RoleBadge';

const PostPngModal = lazy(() =>
  import('./PostPngModal').then((m) => ({ default: m.PostPngModal }))
);

interface PostCardProps {
  post: PostDTO;
  onUpdate: (updated: PostDTO) => void;
  compact?: boolean;
}

export function formatPostTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const mon = String(d.getMonth() + 1).padStart(2, '0');
  const yr = d.getFullYear();
  return `${hh}:${mm} · ${mon}/${day}/${yr}`;
}

export function formatCompactNumber(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

function PostCardInner({ post, onUpdate, compact = false }: PostCardProps) {
  const navigate = useNPostStore((s) => s.navigate);
  const showToast = useNPostStore((s) => s.showToast);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pngModalOpen, setPngModalOpen] = useState(false);
  const isAnonymousPost = Boolean(post.isAnonymous || post.author.id === 'anonymous');

  const toggleLike = useCallback(async () => {
    const optimistic: PostDTO = {
      ...post,
      isLiked: !post.isLiked,
      likesCount: post.likesCount + (post.isLiked ? -1 : 1),
    };
    onUpdate(optimistic);
    try {
      const res = await apiFetch<{ post: PostDTO }>(`/api/v1/posts/${post.id}/like`, {
        method: 'POST',
      });
      onUpdate(res.post);
    } catch {
      onUpdate(post);
      showToast('Could not update like.', 'error');
    }
  }, [post, onUpdate, showToast]);

  const toggleRepost = useCallback(
    async (isStitch = false) => {
      const optimistic: PostDTO = {
        ...post,
        isReposted: !post.isReposted,
        repostsCount: post.repostsCount + (post.isReposted ? -1 : 1),
      };
      onUpdate(optimistic);
      try {
        const res = await apiFetch<{ post: PostDTO }>(`/api/v1/posts/${post.id}/repost`, {
          method: 'POST',
          body: JSON.stringify({ isStitch }),
        });
        onUpdate(res.post);
      } catch {
        onUpdate(post);
        showToast('Could not repost.', 'error');
      }
    },
    [post, onUpdate, showToast]
  );

  const toggleSave = useCallback(async () => {
    const optimistic: PostDTO = { ...post, isSaved: !post.isSaved };
    onUpdate(optimistic);
    try {
      const res = await apiFetch<{ post: PostDTO }>(`/api/v1/posts/${post.id}/save`, {
        method: 'POST',
      });
      onUpdate(res.post);
      showToast(res.post.isSaved ? 'Saved to bookmarks' : 'Removed from saved', 'info');
    } catch {
      onUpdate(post);
    }
  }, [post, onUpdate, showToast]);

  const handleReport = useCallback(async () => {
    setMenuOpen(false);
    try {
      await apiFetch('/api/v1/reports', {
        method: 'POST',
        body: JSON.stringify({
          targetType: 'POST',
          targetId: post.id,
          reason: 'Reported from feed for moderation review',
        }),
      });
      showToast('Report submitted to NPost Moderation.', 'success');
    } catch {
      showToast('Failed to submit report.', 'error');
    }
  }, [post.id, showToast]);

  const handleMute = useCallback(async () => {
    setMenuOpen(false);
    try {
      await apiFetch(`/api/v1/mutes/${post.author.id}`, { method: 'POST' });
      showToast(`Muted @${post.author.username}`, 'info');
    } catch {
      showToast('Unable to mute user.', 'error');
    }
  }, [post.author.id, post.author.username, showToast]);

  const handleShare = useCallback(async () => {
    const shareUrl = `${window.location.origin}/post/${post.id}`;
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(shareUrl).catch(() => undefined);
    }
    showToast('Post link copied to clipboard', 'success');
  }, [post.id, showToast]);

  return (
    <article className="npost-feed-item px-4 py-4 border-b border-white/[0.08] hover:bg-white/[0.015] transition-colors">
      <div className="flex items-start gap-3">
        {isAnonymousPost ? (
          <div className="shrink-0 rounded-full" aria-label="Anonymous author">
            <UserAvatar user={post.author} size="md" />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => navigate(`/profile/${post.author.username}`)}
            aria-label={`View profile of ${post.author.displayName}`}
            className="shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-[#B14AFF]"
          >
            <UserAvatar user={post.author} size="md" />
          </button>
        )}

        <div className="flex-1 min-w-0">
          {/* Header Row */}
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center flex-wrap gap-1.5">
                {isAnonymousPost ? (
                  <>
                    <span className="font-display font-semibold text-sm text-white truncate">
                      Anonymous
                    </span>
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#8B35F5]/20 border border-[#B14AFF]/40 text-[9px] font-semibold uppercase tracking-wider text-[#D4A6FF]">
                      <EyeOff className="w-2.5 h-2.5" />
                      <span>Anonymous</span>
                    </span>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => navigate(`/profile/${post.author.username}`)}
                      className="font-display font-semibold text-sm text-white hover:underline truncate"
                    >
                      {post.author.displayName}
                    </button>
                    <VerifiedBadge
                      telegramVerified={post.author.telegramVerified}
                      isPremium={post.author.isPremium}
                    />
                    <RoleBadge role={post.author.role} />
                  </>
                )}
              </div>
              <p className="text-xs text-[#706B80] truncate">
                {isAnonymousPost ? 'Hidden identity' : `@${post.author.username}`}
              </p>
            </div>

            <div className="relative">
              <button
                type="button"
                onClick={() => setMenuOpen((v) => !v)}
                aria-label={`More options for post by ${post.author.displayName}`}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-[#706B80] hover:text-white hover:bg-white/5"
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>
              {menuOpen && (
                <div className="absolute right-0 mt-1 w-44 bg-[#211B32] border border-white/10 rounded-xl shadow-xl py-1 z-20 text-xs">
                  {!isAnonymousPost && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          navigate(`/send-gift/${post.author.id}`);
                        }}
                        className="w-full px-3 py-2 text-left text-white hover:bg-white/5 flex items-center gap-2"
                      >
                        <Gift className="w-3.5 h-3.5 text-[#B14AFF]" />
                        <span>Send a gift</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleMute}
                        className="w-full px-3 py-2 text-left text-[#A5A0B5] hover:bg-white/5 flex items-center gap-2"
                      >
                        <VolumeX className="w-3.5 h-3.5" />
                        <span>Mute @{post.author.username}</span>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      setPngModalOpen(true);
                    }}
                    className="w-full px-3 py-2 text-left text-white hover:bg-white/5 flex items-center gap-2"
                  >
                    <ImageDown className="w-3.5 h-3.5 text-[#B14AFF]" />
                    <span>Save card as PNG</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleReport}
                    className="w-full px-3 py-2 text-left text-rose-400 hover:bg-white/5 flex items-center gap-2"
                  >
                    <Flag className="w-3.5 h-3.5" />
                    <span>Report post</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Post Body */}
          <button
            type="button"
            onClick={() => navigate(`/post/${post.id}`)}
            className="block w-full text-left mt-2.5 focus-visible:outline-2 focus-visible:outline-[#B14AFF] rounded-lg"
          >
            <p className="text-[14.5px] leading-relaxed text-white whitespace-pre-line break-words">
              {post.content}
            </p>
          </button>

          {/* Media */}
          {!compact && post.mediaUrls.length > 0 && (
            <div className="mt-3 space-y-2">
              {post.mediaUrls.map((url, idx) =>
                url.startsWith('card://') ? (
                  <div
                    key={idx}
                    className="rounded-2xl overflow-hidden border border-white/10 bg-gradient-to-br from-[#211B32] via-[#181525] to-[#12101C] p-5 flex items-center justify-between"
                  >
                    <div>
                      <p className="text-xs font-medium text-[#B14AFF]">Daily Momentum Highlight</p>
                      <p className="font-display text-base font-bold text-white mt-1">
                        Consistency compounds quietly.
                      </p>
                      <p className="text-xs text-[#A5A0B5] mt-1">
                        Shared via NPost Telegram Mini App
                      </p>
                    </div>
                    <div className="w-12 h-12 rounded-2xl npost-gradient-subtle border border-[#B14AFF]/30 flex items-center justify-center shrink-0">
                      <Sparkles className="w-5 h-5 text-[#B14AFF]" />
                    </div>
                  </div>
                ) : (
                  <img
                    key={idx}
                    src={url}
                    alt={`Attachment ${idx + 1} by ${post.author.displayName}`}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="w-full max-h-80 object-cover rounded-2xl border border-white/10"
                  />
                )
              )}
            </div>
          )}

          {/* Quoted Post */}
          {post.quotedPost && (() => {
            const isQuotedAnon = post.quotedPost.author.id === 'anonymous';
            return (
              <button
                type="button"
                onClick={() => navigate(`/post/${post.quotedPost!.id}`)}
                className="mt-3 w-full text-left rounded-2xl bg-[#181525] border border-white/[0.08] p-3.5 hover:border-[#B14AFF]/40 transition-colors"
              >
                <div className="flex items-center gap-1.5 flex-wrap">
                  <UserAvatar user={post.quotedPost.author} size="xs" />
                  <span className="text-xs font-semibold text-white">
                    {isQuotedAnon ? 'Anonymous' : post.quotedPost.author.displayName}
                  </span>
                  {!isQuotedAnon && <RoleBadge role={post.quotedPost.author.role} />}
                  <span className="text-xs text-[#706B80]">
                    {isQuotedAnon ? 'Hidden identity' : `@${post.quotedPost.author.username}`}
                  </span>
                </div>
                <p className="text-xs text-[#A5A0B5] mt-2 line-clamp-3 leading-relaxed">
                  {post.quotedPost.content}
                </p>
              </button>
            );
          })()}

          {/* Hashtags & Metadata */}
          <div className="mt-3 flex items-center justify-between gap-2 flex-wrap text-xs">
            <div className="flex items-center gap-2 flex-wrap">
              {post.hashtags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => navigate(`/explore?q=${encodeURIComponent(tag)}`)}
                  className="text-[#B14AFF] hover:underline font-medium"
                >
                  {tag}
                </button>
              ))}
            </div>
            <span className="text-[#706B80] tabular-nums">
              {formatPostTimestamp(post.createdAt)} · {formatCompactNumber(post.viewsCount)} Views
            </span>
          </div>

          {/* Action Bar */}
          <div className="mt-3 pt-2.5 border-t border-white/[0.06] flex items-center justify-between gap-1 text-xs text-[#A5A0B5]">
            <button
              type="button"
              onClick={() => toggleRepost(false)}
              aria-label={`Repost (${post.repostsCount})`}
              className={`min-h-[38px] px-2 rounded-lg flex items-center gap-1.5 transition-colors tabular-nums ${
                post.isReposted ? 'text-[#B14AFF]' : 'hover:text-white hover:bg-white/5'
              }`}
            >
              <Repeat2 className="w-4 h-4" />
              <span>{post.repostsCount}</span>
              <span className="hidden sm:inline">Repost</span>
            </button>

            <button
              type="button"
              onClick={() => navigate(`/post/${post.id}`)}
              aria-label={`Comments (${post.commentsCount})`}
              className="min-h-[38px] px-2 rounded-lg flex items-center gap-1.5 hover:text-white hover:bg-white/5 transition-colors tabular-nums"
            >
              <MessageCircle className="w-4 h-4" />
              <span>{post.commentsCount}</span>
              <span className="hidden sm:inline">Reply</span>
            </button>

            <button
              type="button"
              onClick={toggleLike}
              aria-label={`Like (${post.likesCount})`}
              className={`min-h-[38px] px-2 rounded-lg flex items-center gap-1.5 transition-colors tabular-nums ${
                post.isLiked ? 'text-rose-400' : 'hover:text-white hover:bg-white/5'
              }`}
            >
              <Heart className={`w-4 h-4 ${post.isLiked ? 'fill-current' : ''}`} />
              <span>{post.likesCount}</span>
              <span className="hidden sm:inline">Likes</span>
            </button>

            <button
              type="button"
              onClick={toggleSave}
              aria-label={post.isSaved ? 'Unsave post' : 'Save post'}
              className={`min-h-[38px] px-2 rounded-lg flex items-center gap-1.5 transition-colors ${
                post.isSaved ? 'text-[#B14AFF]' : 'hover:text-white hover:bg-white/5'
              }`}
            >
              <Bookmark className={`w-4 h-4 ${post.isSaved ? 'fill-current' : ''}`} />
              <span className="hidden sm:inline">Saved</span>
            </button>

            <button
              type="button"
              onClick={() => setPngModalOpen(true)}
              aria-label="Convert post card to PNG"
              title="Save card as PNG"
              className="min-h-[38px] px-2 rounded-lg flex items-center gap-1.5 hover:text-white hover:bg-white/5 transition-colors"
            >
              <ImageDown className="w-4 h-4" />
              <span className="hidden sm:inline">PNG</span>
            </button>

            <button
              type="button"
              onClick={handleShare}
              aria-label="Share post"
              className="min-h-[38px] px-2 rounded-lg flex items-center justify-center hover:text-white hover:bg-white/5 transition-colors"
            >
              <Share2 className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {pngModalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <Suspense fallback={null}>
            <PostPngModal post={post} onClose={() => setPngModalOpen(false)} />
          </Suspense>,
          document.body
        )}
    </article>
  );
}

export const PostCard = memo(PostCardInner);
