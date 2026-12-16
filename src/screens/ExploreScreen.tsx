import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, Search } from 'lucide-react';
import type { PostDTO, PublicUserSummary } from '../shared/types';
import { apiFetch } from '../lib/api';
import { useNPostStore } from '../stores/useNPostStore';
import { AppShell } from '../components/layout/AppShell';
import { RoleBadge, UserAvatar, VerifiedBadge } from '../components/badges/RoleBadge';
import { PostCard } from '../components/posts/PostCard';

interface SuggestedPerson extends PublicUserSummary {
  isFollowing: boolean;
}

export function ExploreScreen() {
  const navigate = useNPostStore((s) => s.navigate);
  const route = useNPostStore((s) => s.route);
  const showToast = useNPostStore((s) => s.showToast);
  const initialQuery = new URLSearchParams(route.split('?')[1] || '').get('q') || '';
  const [query, setQuery] = useState(initialQuery);
  const [topics, setTopics] = useState<{ rank: string; tag: string; postsLabel: string }[]>([]);
  const [people, setPeople] = useState<SuggestedPerson[]>([]);
  const [matchingPosts, setMatchingPosts] = useState<PostDTO[]>([]);
  const [loading, setLoading] = useState(true);

  const loadExplore = useCallback(async (q: string) => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        trendingTopics?: { rank: string; tag: string; postsLabel: string }[];
        people?: SuggestedPerson[];
        matchingPosts?: PostDTO[];
      }>(`/api/v1/explore?q=${encodeURIComponent(q)}`);
      setTopics(Array.isArray(res.trendingTopics) ? res.trendingTopics : []);
      setPeople(Array.isArray(res.people) ? res.people : []);
      setMatchingPosts(Array.isArray(res.matchingPosts) ? res.matchingPosts : []);
    } catch {
      // Keep existing state on transient errors
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => loadExplore(query), 180);
    return () => clearTimeout(timer);
  }, [query, loadExplore]);

  const toggleFollow = useCallback(
    async (person: SuggestedPerson) => {
      setPeople((prev) =>
        prev.map((p) => (p.id === person.id ? { ...p, isFollowing: !p.isFollowing } : p))
      );
      try {
        await apiFetch(`/api/v1/follows/${person.id}`, { method: 'POST' });
      } catch {
        setPeople((prev) =>
          prev.map((p) => (p.id === person.id ? { ...p, isFollowing: person.isFollowing } : p))
        );
        showToast('Failed to update follow status.', 'error');
      }
    },
    [showToast]
  );

  const handleUpdateMatchingPost = useCallback((upd: PostDTO) => {
    setMatchingPosts((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
  }, []);

  return (
    <AppShell title="Explore">
      <div className="p-4 space-y-6">
        {/* Search Input */}
        <div className="relative">
          <Search className="w-4 h-4 text-[#706B80] absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search people, topics and moments"
            aria-label="Search people, topics and moments"
            className="w-full bg-[#181525] border border-white/[0.08] rounded-2xl pl-10 pr-4 py-3 text-sm text-white placeholder-[#706B80] focus:outline-none focus:border-[#B14AFF]"
          />
        </div>

        {/* Trending Right Now */}
        <section className="space-y-3">
          <h2 className="text-xs font-semibold tracking-wider uppercase text-[#706B80]">
            Trending Right Now
          </h2>
          <div className="npost-card rounded-2xl divide-y divide-white/[0.06]">
            {topics.length === 0 ? (
              <p className="p-4 text-xs text-[#706B80]">
                No trending hashtags yet. Publish a post with #hashtags to start a trend.
              </p>
            ) : (
              topics.map((t) => (
                <button
                  key={t.tag}
                  type="button"
                  onClick={() => setQuery(t.tag)}
                  className="w-full px-4 py-3.5 flex items-center justify-between hover:bg-white/[0.03] transition-colors text-left"
                >
                  <div className="flex items-center gap-3.5">
                    <span className="font-mono-num text-xs font-semibold text-[#706B80]">
                      {t.rank}
                    </span>
                    <div>
                      <p className="text-sm font-semibold text-white">{t.tag}</p>
                      <p className="text-xs text-[#706B80] tabular-nums">{t.postsLabel}</p>
                    </div>
                  </div>
                  <ArrowUpRight className="w-4 h-4 text-[#706B80]" />
                </button>
              ))
            )}
          </div>
        </section>

        {/* People to Follow */}
        <section className="space-y-3">
          <h2 className="text-xs font-semibold tracking-wider uppercase text-[#706B80]">
            People to Follow
          </h2>
          {loading && people.length === 0 ? (
            <div className="text-sm text-[#706B80] py-4">Searching community...</div>
          ) : people.length === 0 ? (
            <div className="npost-card rounded-2xl p-4 text-xs text-[#706B80]">
              No other members found yet. Invite friends to join NPost!
            </div>
          ) : (
            <div className="npost-card rounded-2xl divide-y divide-white/[0.06]">
              {people.map((person) => (
                <div
                  key={person.id}
                  className="px-4 py-3.5 flex items-center justify-between gap-3"
                >
                  <button
                    type="button"
                    onClick={() => navigate(`/profile/${person.username}`)}
                    className="flex items-center gap-3 min-w-0 flex-1 text-left"
                  >
                    <UserAvatar user={person} size="md" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-sm font-semibold text-white truncate">
                          {person.displayName}
                        </span>
                        <VerifiedBadge
                          telegramVerified={person.telegramVerified}
                          isPremium={person.isPremium}
                        />
                        <RoleBadge role={person.role} />
                      </div>
                      <p className="text-xs text-[#706B80] truncate">
                        @{person.username} · {person.categoryLabel || 'Member'}
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => toggleFollow(person)}
                    className={`px-4 py-2 rounded-xl text-xs font-semibold min-h-[38px] shrink-0 transition-colors ${
                      person.isFollowing
                        ? 'bg-[#211B32] text-[#A5A0B5] border border-white/10'
                        : 'npost-gradient text-white'
                    }`}
                  >
                    {person.isFollowing ? 'Following' : 'Follow'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Matching Posts when searching */}
        {query.trim().length > 0 && (
          <section className="space-y-2">
            <h2 className="text-xs font-semibold tracking-wider uppercase text-[#706B80]">
              Matching Moments ({matchingPosts.length})
            </h2>
            <div className="npost-card rounded-2xl overflow-hidden">
              {matchingPosts.length === 0 ? (
                <p className="p-4 text-sm text-[#706B80]">No posts matched “{query}”.</p>
              ) : (
                matchingPosts.map((p) => (
                  <PostCard key={p.id} post={p} onUpdate={handleUpdateMatchingPost} />
                ))
              )}
            </div>
          </section>
        )}
      </div>
    </AppShell>
  );
}
