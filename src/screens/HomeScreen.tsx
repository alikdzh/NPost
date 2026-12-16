import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import type { PostDTO } from '../shared/types';
import { apiFetch } from '../lib/api';
import { type FeedTab, useNPostStore } from '../stores/useNPostStore';
import { AppShell } from '../components/layout/AppShell';
import { PostCard } from '../components/posts/PostCard';

const FEED_CACHE_TTL_MS = 45_000;
const INITIAL_FEED_PAGE_SIZE = 12;

export function HomeScreen() {
  const navigate = useNPostStore((s) => s.navigate);
  const showToast = useNPostStore((s) => s.showToast);
  const tab = useNPostStore((s) => s.homeActiveTab);
  const setTab = useNPostStore((s) => s.setHomeActiveTab);
  const cachedTab = useNPostStore((s) => s.feedCache[tab]);
  const setFeedCache = useNPostStore((s) => s.setFeedCache);
  const updateCachedPost = useNPostStore((s) => s.updateCachedPost);

  const [posts, setPosts] = useState<PostDTO[]>(() => cachedTab?.posts ?? []);
  const [nextCursor, setNextCursor] = useState<string | null>(() => cachedTab?.nextCursor ?? null);
  const [loading, setLoading] = useState(() => !(cachedTab && cachedTab.posts.length > 0));
  const [loadingMore, setLoadingMore] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const loadingMoreRef = useRef(false);
  const postsRef = useRef<PostDTO[]>(posts);
  postsRef.current = posts;

  const loadFeed = useCallback(
    async (selectedTab: FeedTab, forceRefresh = false) => {
      const existingCache = useNPostStore.getState().feedCache[selectedTab];
      if (
        !forceRefresh &&
        existingCache &&
        Date.now() - existingCache.fetchedAt < FEED_CACHE_TTL_MS
      ) {
        setPosts(existingCache.posts);
        setNextCursor(existingCache.nextCursor);
        setFeedError(null);
        setLoading(false);
        return;
      }

      setLoading(true);
      setFeedError(null);
      try {
        const res = await apiFetch<{ posts?: PostDTO[]; nextCursor?: string | null }>(
          `/api/v1/posts?feed=${selectedTab}&limit=${INITIAL_FEED_PAGE_SIZE}`
        );
        const nextPosts = Array.isArray(res.posts) ? res.posts : [];
        const cursor = res.nextCursor ?? null;
        setPosts(nextPosts);
        setNextCursor(cursor);
        setFeedCache(selectedTab, {
          posts: nextPosts,
          nextCursor: cursor,
          fetchedAt: Date.now(),
          scrollY: 0,
        });
      } catch (err) {
        setPosts((prev) => (Array.isArray(prev) ? prev : []));
        setFeedError(err instanceof Error ? err.message : 'Unable to load feed.');
      } finally {
        setLoading(false);
      }
    },
    [setFeedCache]
  );

  useEffect(() => {
    void loadFeed(tab, false);
  }, [tab, loadFeed]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const res = await apiFetch<{ posts?: PostDTO[]; nextCursor?: string | null }>(
        `/api/v1/posts?feed=${tab}&cursor=${encodeURIComponent(nextCursor)}&limit=${INITIAL_FEED_PAGE_SIZE}`
      );
      const more = Array.isArray(res.posts) ? res.posts : [];
      const newCursor = res.nextCursor ?? null;
      const base = Array.isArray(postsRef.current) ? postsRef.current : [];
      const seen = new Set(base.map((p) => p.id));
      const merged = [...base, ...more.filter((p) => !seen.has(p.id))];
      setPosts(merged);
      setNextCursor(newCursor);
      setFeedCache(tab, {
        posts: merged,
        nextCursor: newCursor,
        fetchedAt: Date.now(),
        scrollY: window.scrollY || 0,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load more posts.', 'error');
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [nextCursor, tab, setFeedCache, showToast]);

  // Automatic infinite scroll via IntersectionObserver
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !nextCursor || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !loadingMoreRef.current) {
          void loadMore();
        }
      },
      { rootMargin: '320px 0px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [nextCursor, loadMore]);

  const handleUpdatePost = useCallback(
    (updated: PostDTO) => {
      setPosts((prev) =>
        (Array.isArray(prev) ? prev : []).map((p) => (p.id === updated.id ? updated : p))
      );
      updateCachedPost(updated);
    },
    [updateCachedPost]
  );

  const safePosts = Array.isArray(posts) ? posts : [];

  return (
    <AppShell>
      {/* Feed Category Tabs */}
      <div className="sticky top-14 z-20 bg-[#09080F]/90 backdrop-blur-md border-b border-white/[0.08] px-4 flex items-center justify-between">
        <div className="flex items-center gap-6" role="tablist" aria-label="Feed categories">
          {(
            [
              ['for_you', 'For you'],
              ['following', 'Following'],
              ['trending', 'Trending'],
            ] as const
          ).map(([key, label]) => {
            const active = tab === key;
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(key)}
                className={`relative py-3.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active ? 'text-white' : 'text-[#706B80] hover:text-[#A5A0B5]'
                }`}
              >
                <span>{label}</span>
                {active && (
                  <span className="absolute bottom-0 left-0 right-0 h-0.5 rounded-full bg-[#B14AFF]" />
                )}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => loadFeed(tab, true)}
          aria-label="Refresh feed"
          className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-[#706B80] hover:text-white hover:bg-white/5"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Feed Content */}
      {loading && safePosts.length === 0 ? (
        <div className="p-4 space-y-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="rounded-2xl bg-[#181525] p-4 animate-pulse space-y-3">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-full bg-white/10" />
                <div className="space-y-1.5 flex-1">
                  <div className="h-3.5 w-32 bg-white/10 rounded" />
                  <div className="h-3 w-20 bg-white/5 rounded" />
                </div>
              </div>
              <div className="h-4 w-full bg-white/10 rounded" />
              <div className="h-4 w-2/3 bg-white/5 rounded" />
            </div>
          ))}
        </div>
      ) : feedError && safePosts.length === 0 ? (
        <div className="px-6 py-16 text-center space-y-3">
          <p className="font-display text-base font-semibold text-white">Unable to load feed</p>
          <p className="text-sm text-[#A5A0B5] max-w-sm mx-auto">{feedError}</p>
          <button
            type="button"
            onClick={() => loadFeed(tab, true)}
            className="mt-2 px-5 py-2.5 rounded-xl npost-gradient text-xs font-semibold text-white min-h-[40px]"
          >
            Retry
          </button>
        </div>
      ) : safePosts.length === 0 ? (
        <div className="px-6 py-16 text-center space-y-3">
          <p className="font-display text-base font-semibold text-white">No moments here yet</p>
          <p className="text-sm text-[#A5A0B5]">
            {tab === 'following'
              ? 'Follow creators in Explore or share your first check-in moment.'
              : 'Be the first to post a moment today.'}
          </p>
          <button
            type="button"
            onClick={() => navigate('/create-post')}
            className="mt-2 px-5 py-2.5 rounded-xl npost-gradient text-xs font-semibold text-white min-h-[40px]"
          >
            Create Post
          </button>
        </div>
      ) : (
        <div>
          {safePosts.map((post) => (
            <PostCard key={post.id} post={post} onUpdate={handleUpdatePost} />
          ))}

          {nextCursor && (
            <div ref={sentinelRef} className="p-4 text-center">
              <button
                type="button"
                onClick={loadMore}
                disabled={loadingMore}
                className="px-5 py-2.5 rounded-xl bg-[#181525] border border-white/10 text-xs font-medium text-[#A5A0B5] hover:text-white min-h-[40px]"
              >
                {loadingMore ? 'Loading more moments...' : 'Load more moments'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Floating Compose FAB matching PDF Home screen */}
      <button
        type="button"
        onClick={() => navigate('/create-post')}
        aria-label="Compose new post"
        className="lg:hidden fixed bottom-20 right-4 z-30 w-14 h-14 rounded-full npost-gradient text-white shadow-xl shadow-[#8B35F5]/35 flex items-center justify-center active:scale-95 transition-transform"
      >
        <Plus className="w-6 h-6" />
      </button>
    </AppShell>
  );
}
