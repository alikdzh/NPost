import { useCallback, useEffect, useState } from 'react';
import { Flame, Heart, Plus, Search, UserPlus, Users, X } from 'lucide-react';
import type {
  CoupleStreakDTO,
  FriendStreakDTO,
  GroupStreakDTO,
  UserSearchResultDTO,
} from '../shared/types';
import { apiFetch } from '../lib/api';
import { useNPostStore } from '../stores/useNPostStore';
import { AppShell } from '../components/layout/AppShell';
import { RoleBadge, UserAvatar } from '../components/badges/RoleBadge';

type ConnFilter = 'ALL' | 'FRIENDS' | 'COUPLE' | 'GROUP';

export function ConnectionsScreen() {
  const { navigate, openModal, showToast } = useNPostStore();
  const [filter, setFilter] = useState<ConnFilter>('ALL');
  const [friends, setFriends] = useState<FriendStreakDTO[]>([]);
  const [couples, setCouples] = useState<CoupleStreakDTO[]>([]);
  const [groups, setGroups] = useState<GroupStreakDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchingUsers, setSearchingUsers] = useState(false);
  const [candidates, setCandidates] = useState<UserSearchResultDTO[]>([]);
  const [inviteType, setInviteType] = useState<'FRIEND' | 'COUPLE'>('FRIEND');

  const loadConnections = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        friends?: FriendStreakDTO[];
        couples?: CoupleStreakDTO[];
        groups?: GroupStreakDTO[];
      }>('/api/v1/connections');
      setFriends(Array.isArray(res.friends) ? res.friends : []);
      setCouples(Array.isArray(res.couples) ? res.couples : []);
      setGroups(Array.isArray(res.groups) ? res.groups : []);
    } catch {
      // Ignore transient errors
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadConnections();
  }, [loadConnections]);

  const openInviteModal = () => {
    setSearchQuery('');
    setInviteOpen(true);
  };

  useEffect(() => {
    if (!inviteOpen) return;
    let cancelled = false;
    setSearchingUsers(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiFetch<{ users?: UserSearchResultDTO[] }>(
          `/api/v1/users/search?q=${encodeURIComponent(searchQuery.trim())}&limit=20`
        );
        if (!cancelled) {
          setCandidates(Array.isArray(res.users) ? res.users : []);
        }
      } catch {
        if (!cancelled) setCandidates([]);
      } finally {
        if (!cancelled) setSearchingUsers(false);
      }
    }, 200);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [inviteOpen, searchQuery]);

  const sendInvite = async (person: UserSearchResultDTO) => {
    try {
      await apiFetch('/api/v1/streaks/invitations', {
        method: 'POST',
        body: JSON.stringify({ recipientId: person.id, invitationType: inviteType }),
      });
      setInviteOpen(false);
      openModal({ kind: 'INVITE_SENT', recipientName: person.displayName });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to send invite.', 'error');
    }
  };

  return (
    <AppShell title="Connections">
      <div className="p-4 space-y-5">
        {/* Category Filter Tabs */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 p-1 rounded-xl bg-[#12101C] border border-white/[0.08]">
            {(
              [
                ['ALL', 'All'],
                ['FRIENDS', 'Friends'],
                ['COUPLE', 'Couple'],
                ['GROUP', 'Group'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                  filter === key
                    ? 'bg-[#211B32] text-white'
                    : 'text-[#706B80] hover:text-[#A5A0B5]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={openInviteModal}
            className="px-3 py-2 rounded-xl bg-[#211B32] border border-white/10 text-xs font-medium text-white flex items-center gap-1.5 min-h-[38px] shrink-0"
          >
            <UserPlus className="w-3.5 h-3.5 text-[#B14AFF]" />
            <span>Invite</span>
          </button>
        </div>

        <p className="text-xs text-[#706B80]">Keep shared momentum going.</p>

        {loading ? (
          <div className="text-sm text-[#A5A0B5] py-6">Loading streaks...</div>
        ) : (
          <div className="space-y-6">
            {/* Couple Streak */}
            {(filter === 'ALL' || filter === 'COUPLE') && (
              <section className="space-y-2.5">
                <h2 className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
                  Couple Streak
                </h2>
                {couples.length === 0 ? (
                  <p className="text-xs text-[#706B80] npost-card rounded-2xl p-4">
                    No active couple streak yet. Invite someone special to start.
                  </p>
                ) : (
                  couples.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => navigate(`/streak/couple/${c.id}`)}
                      className="w-full npost-card rounded-2xl p-4 flex items-center justify-between gap-3 hover:border-[#B14AFF]/40 transition-colors text-left"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <UserAvatar user={c.partner} size="md" />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-display text-sm font-semibold text-white truncate">
                              {c.partner.displayName}
                            </span>
                            <RoleBadge role={c.partner.role} />
                          </div>
                          <p className="text-xs text-[#A5A0B5] tabular-nums">
                            {c.currentDays} day streak · {c.checkedCountToday}/2 today
                          </p>
                        </div>
                      </div>
                      <Heart className="w-5 h-5 text-[#B14AFF] shrink-0" />
                    </button>
                  ))
                )}
              </section>
            )}

            {/* Friend Streaks */}
            {(filter === 'ALL' || filter === 'FRIENDS') && (
              <section className="space-y-2.5">
                <h2 className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
                  Friend Streaks
                </h2>
                <div className="space-y-2.5">
                  {friends.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => navigate(`/streak/friend/${f.id}`)}
                      className="w-full npost-card rounded-2xl p-4 flex items-center justify-between gap-3 hover:border-[#B14AFF]/40 transition-colors text-left"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <UserAvatar user={f.partner} size="md" />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-display text-sm font-semibold text-white truncate">
                              {f.partner.displayName}
                            </span>
                            <RoleBadge role={f.partner.role} />
                          </div>
                          <p className="text-xs text-[#A5A0B5] tabular-nums">
                            {f.currentDays} day streak · {f.checkedCountToday}/2 today
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 text-xs font-semibold text-[#B14AFF] tabular-nums shrink-0">
                        <Flame className="w-4 h-4" />
                        <span>{f.currentDays}</span>
                      </div>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* Group Streaks */}
            {(filter === 'ALL' || filter === 'GROUP') && (
              <section className="space-y-2.5">
                <h2 className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
                  Group Streaks
                </h2>
                <div className="space-y-2.5">
                  {groups.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => navigate(`/streak/group/${g.id}`)}
                      className="w-full npost-card rounded-2xl p-4 flex items-center justify-between gap-3 hover:border-[#B14AFF]/40 transition-colors text-left"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-11 h-11 rounded-full bg-[#211B32] border border-white/10 flex items-center justify-center text-[#B14AFF] shrink-0">
                          <Users className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <p className="font-display text-sm font-semibold text-white truncate">
                            {g.name}
                          </p>
                          <p className="text-xs text-[#A5A0B5] tabular-nums">
                            {g.currentDays} Days Streak
                          </p>
                        </div>
                      </div>
                      <span className="font-mono-num text-xs font-semibold text-white bg-[#211B32] border border-white/10 rounded-lg px-2.5 py-1 shrink-0">
                        {g.checkedInTodayCount} / {g.totalMembers}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            <button
              type="button"
              onClick={() => navigate('/streak/create-group')}
              className="w-full py-3.5 rounded-xl npost-gradient text-sm font-semibold text-white flex items-center justify-center gap-2 min-h-[48px] shadow-lg shadow-[#8B35F5]/20"
            >
              <Plus className="w-4 h-4" />
              <span>Create a group</span>
            </button>
          </div>
        )}
      </div>

      {/* Invite Friend / Couple Modal */}
      {inviteOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div className="w-full sm:max-w-md max-h-[90dvh] overflow-y-auto bg-[#12101C] border border-white/10 rounded-t-3xl sm:rounded-3xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-white">Start a Shared Streak</h3>
              <button
                type="button"
                onClick={() => setInviteOpen(false)}
                className="text-xs text-[#A5A0B5] hover:text-white"
              >
                Close
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {(['FRIEND', 'COUPLE'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setInviteType(t)}
                  className={`py-2 rounded-xl text-xs font-semibold border ${
                    inviteType === t
                      ? 'bg-[#8B35F5]/20 border-[#B14AFF] text-white'
                      : 'bg-[#181525] border-white/10 text-[#A5A0B5]'
                  }`}
                >
                  {t === 'FRIEND' ? 'Friend Streak' : 'Couple Streak'}
                </button>
              ))}
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-[#706B80] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by name, @username, or ID..."
                aria-label="Search user by name, username, or ID"
                className="w-full bg-[#181525] border border-white/10 rounded-xl pl-9 pr-9 py-2.5 text-xs text-white placeholder-[#706B80] focus:outline-none focus:border-[#B14AFF]"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#706B80] hover:text-white p-1"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="max-h-64 overflow-y-auto divide-y divide-white/[0.06]">
              {searchingUsers ? (
                <p className="py-6 text-center text-xs text-[#A5A0B5]">Searching users...</p>
              ) : candidates.length === 0 ? (
                <p className="py-6 text-center text-xs text-[#706B80]">
                  {searchQuery.trim()
                    ? `No users found matching "${searchQuery.trim()}". Try a name, @username, or Telegram ID.`
                    : 'No other active users available to invite right now.'}
                </p>
              ) : (
                candidates.map((p) => (
                  <div key={p.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <UserAvatar user={p} size="sm" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1">
                          <span className="text-xs font-semibold text-white truncate">
                            {p.displayName}
                          </span>
                          <RoleBadge role={p.role} />
                        </div>
                        <span className="text-[11px] text-[#706B80] block truncate">
                          @{p.username} · ID: <span className="font-mono-num">{p.telegramId}</span>
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => sendInvite(p)}
                      className="px-3 py-1.5 rounded-lg npost-gradient text-xs font-semibold text-white shrink-0"
                    >
                      Invite
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
