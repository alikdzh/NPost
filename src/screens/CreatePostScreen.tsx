import { useRef, useState } from 'react';
import { AtSign, EyeOff, Globe, Hash, ImagePlus, X } from 'lucide-react';
import type { PostDTO } from '../shared/types';
import { apiFetch } from '../lib/api';
import { uploadPostImage } from '../lib/imageUpload';
import {
  canFitPostMediaBudget,
  formatBytesCompact,
  MAX_POST_IMAGES_COUNT,
} from '../lib/postImageCompressionRules';
import { useNPostStore } from '../stores/useNPostStore';
import { AppShell } from '../components/layout/AppShell';
import { RoleBadge, UserAvatar } from '../components/badges/RoleBadge';
import { NPostSelect } from '../components/ui/NPostSelect';

export function CreatePostScreen() {
  const currentUser = useNPostStore((s) => s.currentUser);
  const openModal = useNPostStore((s) => s.openModal);
  const showToast = useNPostStore((s) => s.showToast);
  const invalidateFeedCache = useNPostStore((s) => s.invalidateFeedCache);
  const [content, setContent] = useState('');
  const [replyPolicy, setReplyPolicy] = useState<'EVERYONE' | 'FOLLOWERS' | 'MENTIONED'>('EVERYONE');
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [mediaUrls, setMediaUrls] = useState<string[]>([]);
  const [compressingCount, setCompressingCount] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const handleImageSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const remainingSlots = MAX_POST_IMAGES_COUNT - mediaUrls.length;
    const files = Array.from(e.target.files ?? []).slice(0, Math.max(0, remainingSlots));
    e.target.value = '';
    if (files.length === 0) return;

    setCompressingCount((c) => c + files.length);
    let currentUrls = [...mediaUrls];
    let addedCount = 0;
    let totalOrig = 0;
    let totalCompressed = 0;

    try {
      for (const file of files) {
        try {
          const result = await uploadPostImage(file);
          if (!canFitPostMediaBudget(currentUrls, result.url)) {
            showToast('Total post media size limit reached (max 4 optimized images).', 'error');
            break;
          }
          currentUrls = [...currentUrls, result.url];
          setMediaUrls(currentUrls);
          addedCount += 1;
          totalOrig += result.originalBytes;
          totalCompressed += result.compressedBytes;
        } catch (err) {
          showToast(err instanceof Error ? err.message : 'Unable to process image.', 'error');
        }
      }

      if (addedCount > 0 && totalCompressed < totalOrig) {
        showToast(
          `${addedCount} image${addedCount > 1 ? 's' : ''} compressed (${formatBytesCompact(totalOrig)} → ${formatBytesCompact(totalCompressed)})`,
          'success'
        );
      }
    } finally {
      setCompressingCount((c) => Math.max(0, c - files.length));
    }
  };

  const insertToken = (token: string) => {
    setContent((prev) => {
      const next = prev.length > 0 && !prev.endsWith(' ') ? `${prev} ${token}` : `${prev}${token}`;
      return next.slice(0, 300);
    });
  };

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim() || submitting) return;
    setSubmitting(true);
    try {
      const res = await apiFetch<{ post: PostDTO }>('/api/v1/posts', {
        method: 'POST',
        body: JSON.stringify({
          content: content.trim(),
          mediaUrls,
          replyPolicy,
          isAnonymous,
        }),
      });
      setContent('');
      setMediaUrls([]);
      setIsAnonymous(false);
      invalidateFeedCache();
      openModal({ kind: 'POST_LIVE', postId: res.post.id });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to publish post.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AppShell title="Create Post" showBack>
      <form onSubmit={handlePublish} className="p-4 space-y-5 max-w-xl mx-auto">
        {currentUser && (
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              {isAnonymous ? (
                <UserAvatar
                  user={{
                    displayName: 'Anonymous',
                    avatarInitials: '?',
                    avatarColor: 'from-[#2D2448] to-[#1A152B]',
                    avatarUrl: null,
                  }}
                  size="md"
                />
              ) : (
                <UserAvatar user={currentUser} size="md" />
              )}
              <div>
                <div className="flex items-center gap-1.5">
                  <span className="font-display text-sm font-semibold text-white">
                    {isAnonymous ? 'Anonymous' : currentUser.displayName}
                  </span>
                  {isAnonymous ? (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#8B35F5]/20 border border-[#B14AFF]/40 text-[9px] font-semibold uppercase tracking-wider text-[#D4A6FF]">
                      <EyeOff className="w-2.5 h-2.5" />
                      <span>Hidden Identity</span>
                    </span>
                  ) : (
                    <RoleBadge role={currentUser.role} />
                  )}
                </div>
                <NPostSelect
                  ariaLabel="Who can reply"
                  value={replyPolicy}
                  onChange={(val) =>
                    setReplyPolicy(val as 'EVERYONE' | 'FOLLOWERS' | 'MENTIONED')
                  }
                  align="left"
                  buttonClassName="mt-1 py-1 px-2.5"
                  options={[
                    { value: 'EVERYONE', label: 'Everyone can reply' },
                    { value: 'FOLLOWERS', label: 'Followers only' },
                    { value: 'MENTIONED', label: 'Mentioned only' },
                  ]}
                />
              </div>
            </div>
          </div>
        )}

        <div className="npost-card rounded-2xl p-4 space-y-3">
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder={
              isAnonymous
                ? 'Share a thought anonymously with the NPost community...'
                : "What's happening in your world today?"
            }
            maxLength={300}
            rows={5}
            aria-label="Post content"
            className="w-full bg-transparent text-base text-white placeholder-[#706B80] resize-none focus:outline-none leading-relaxed"
          />

          {mediaUrls.length > 0 && (
            <div className="grid grid-cols-2 gap-2">
              {mediaUrls.map((url, idx) => (
                <div key={idx} className="relative rounded-xl overflow-hidden border border-white/10">
                  <img src={url} alt={`Upload ${idx + 1}`} className="w-full h-32 object-cover" />
                  <button
                    type="button"
                    onClick={() => setMediaUrls((prev) => prev.filter((_, i) => i !== idx))}
                    aria-label="Remove image"
                    className="absolute top-1.5 right-1.5 w-7 h-7 rounded-full bg-black/70 text-white flex items-center justify-center"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="pt-2 border-t border-white/[0.06] flex items-center justify-between text-xs text-[#706B80]">
            <span>A little progress is still progress.</span>
            <span className="font-mono-num">{content.length} / 300</span>
          </div>
        </div>

        {/* Anonymous Posting Option */}
        <label className="npost-card rounded-2xl p-3.5 flex items-center justify-between gap-3 cursor-pointer hover:border-[#B14AFF]/40 transition-colors">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
                isAnonymous ? 'npost-gradient text-white' : 'bg-[#211B32] text-[#B14AFF]'
              }`}
            >
              <EyeOff className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-white">Post as Anonymous</p>
              <p className="text-xs text-[#706B80]">
                Hide your name, @username, and profile from the public feed.
              </p>
            </div>
          </div>
          <input
            type="checkbox"
            checked={isAnonymous}
            onChange={(e) => setIsAnonymous(e.target.checked)}
            aria-label="Post as Anonymous"
            className="w-4 h-4 accent-[#8B35F5] shrink-0"
          />
        </label>

        {/* Composer Tool Grid */}
        <div className="grid grid-cols-2 gap-2.5 text-xs">
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif,image/*"
            multiple
            onChange={handleImageSelect}
            className="hidden"
          />
          <button
            type="button"
            disabled={compressingCount > 0 || mediaUrls.length >= MAX_POST_IMAGES_COUNT}
            onClick={() => fileRef.current?.click()}
            className="npost-card rounded-xl px-3.5 py-3 flex items-center gap-2.5 text-[#A5A0B5] hover:text-white hover:border-[#B14AFF]/40 disabled:opacity-45 min-h-[44px]"
          >
            <ImagePlus className="w-4 h-4 text-[#B14AFF]" />
            <span>
              {compressingCount > 0
                ? 'Compressing...'
                : mediaUrls.length >= MAX_POST_IMAGES_COUNT
                  ? 'Max 4 photos'
                  : 'Add media'}
            </span>
          </button>
          <button
            type="button"
            onClick={() => insertToken('#DailyMomentum')}
            className="npost-card rounded-xl px-3.5 py-3 flex items-center gap-2.5 text-[#A5A0B5] hover:text-white hover:border-[#B14AFF]/40 min-h-[44px]"
          >
            <Hash className="w-4 h-4 text-[#B14AFF]" />
            <span>Hashtag</span>
          </button>
          <button
            type="button"
            onClick={() => insertToken('@')}
            className="npost-card rounded-xl px-3.5 py-3 flex items-center gap-2.5 text-[#A5A0B5] hover:text-white hover:border-[#B14AFF]/40 min-h-[44px]"
          >
            <AtSign className="w-4 h-4 text-[#B14AFF]" />
            <span>Mention</span>
          </button>
          <button
            type="button"
            onClick={() =>
              setReplyPolicy((p) =>
                p === 'EVERYONE' ? 'FOLLOWERS' : p === 'FOLLOWERS' ? 'MENTIONED' : 'EVERYONE'
              )
            }
            className="npost-card rounded-xl px-3.5 py-3 flex items-center gap-2.5 text-[#A5A0B5] hover:text-white hover:border-[#B14AFF]/40 min-h-[44px]"
          >
            <Globe className="w-4 h-4 text-[#B14AFF]" />
            <span>{replyPolicy === 'EVERYONE' ? 'Everyone' : replyPolicy === 'FOLLOWERS' ? 'Followers' : 'Mentioned'}</span>
          </button>
        </div>

        <div className="space-y-2 pt-2">
          <button
            type="submit"
            disabled={!content.trim() || submitting || compressingCount > 0}
            className="w-full py-3.5 rounded-xl npost-gradient disabled:opacity-40 text-sm font-semibold text-white shadow-lg shadow-[#8B35F5]/25 min-h-[48px]"
          >
            {compressingCount > 0
              ? 'Optimizing media...'
              : submitting
                ? 'Publishing...'
                : isAnonymous
                  ? 'Publish Anonymously'
                  : 'Publish'}
          </button>
          <p className="text-center text-xs text-[#706B80]">
            {isAnonymous
              ? 'Your post will appear anonymously on the public feed.'
              : 'Your post will appear in your followers’ feeds.'}
          </p>
        </div>
      </form>
    </AppShell>
  );
}
