import { useCallback, useEffect, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import type { LeaderboardEntryDTO } from '../shared/types';
import { apiFetch } from '../lib/api';
import { useNPostStore } from '../stores/useNPostStore';
import { AppShell } from '../components/layout/AppShell';
import { RoleBadge, UserAvatar } from '../components/badges/RoleBadge';

export function LeaderboardScreen() {
  const { navigate } = useNPostStore();
  const [category, setCategory] = useState<'friends' | 'couple' | 'group'>('friends');
  const [period, setPeriod] = useState<'weekly' | 'monthly' | 'all_time'>('weekly');
  const [entries, setEntries] = useState<LeaderboardEntryDTO[]>([]);
  const [loading, setLoading] = useState(true);

  const loadBoard = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ entries?: LeaderboardEntryDTO[] }>(
        `/api/v1/leaderboard?category=${category}&period=${period}`
      );
      setEntries(Array.isArray(res.entries) ? res.entries : []);
    } catch {
      // Ignore transient errors
    } finally {
      setLoading(false);
    }
  }, [category, period]);

  useEffect(() => {
    loadBoard();
  }, [loadBoard]);

  const topThree = entries.slice(0, 3);
  const podiumOrder = [topThree[1], topThree[0], topThree[2]].filter(
    (x): x is LeaderboardEntryDTO => Boolean(x)
  );
  const rest = entries.slice(3);

  return (
    <AppShell title="Leaderboard">
      <div className="p-4 space-y-5">
        {/* Category Switcher */}
        <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#12101C] border border-white/[0.08]">
          {(
            [
              ['friends', 'Friends'],
              ['couple', 'Couple'],
              ['group', 'Group'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setCategory(key)}
              className={`py-2 rounded-lg text-xs font-semibold transition-colors ${
                category === key ? 'bg-[#211B32] text-white' : 'text-[#706B80] hover:text-[#A5A0B5]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Timeframe Filters */}
        <div className="flex items-center justify-center gap-6 text-xs">
          {(
            [
              ['weekly', 'Weekly'],
              ['monthly', 'Monthly'],
              ['all_time', 'All Time'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setPeriod(key)}
              className={`font-semibold pb-1 border-b-2 transition-colors ${
                period === key
                  ? 'text-white border-[#B14AFF]'
                  : 'text-[#706B80] border-transparent hover:text-[#A5A0B5]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="py-10 text-center text-sm text-[#A5A0B5]">Calculating rankings...</div>
        ) : entries.length === 0 ? (
          <div className="npost-card rounded-2xl p-8 text-center space-y-2">
            <p className="font-display text-sm font-semibold text-white">No rankings yet</p>
            <p className="text-xs text-[#706B80]">
              Start a friend, couple, or group streak to appear on the live leaderboard.
            </p>
          </div>
        ) : (
          <>
            {/* Podium */}
            {podiumOrder.length > 0 && (
              <div className="npost-card rounded-2xl p-5 pt-6 grid grid-cols-3 gap-3 items-end text-center">
                {podiumOrder.map((item) => {
                  const isFirst = item.rank === 1;
                  return (
                    <button
                      key={`${item.rank}-${item.user.id}`}
                      type="button"
                      onClick={() => navigate(`/profile/${item.user.username}`)}
                      className={`flex flex-col items-center gap-2 ${isFirst ? '-mt-4' : ''}`}
                    >
                      <div className="relative">
                        <UserAvatar user={item.user} size={isFirst ? 'lg' : 'md'} />
                        <span
                          className={`absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-5 h-5 rounded-full text-[10px] font-bold flex items-center justify-center border border-[#09080F] ${
                            isFirst ? 'npost-gradient text-white' : 'bg-[#211B32] text-white'
                          }`}
                        >
                          {item.rank}
                        </span>
                      </div>
                      <div className="min-w-0 w-full mt-1">
                        <p className="text-xs font-semibold text-white truncate">
                          {item.label.split(' ')[0]}
                        </p>
                        <div className="flex justify-center mt-0.5">
                          <RoleBadge role={item.user.role} />
                        </div>
                        <p className="text-[11px] font-mono-num text-[#B14AFF] mt-1">
                          {item.streakDays}d
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Your Circle List */}
            {rest.length > 0 && (
              <div className="space-y-2.5">
                <h2 className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
                  Your Circle
                </h2>
                <div className="npost-card rounded-2xl divide-y divide-white/[0.06]">
                  {rest.map((item) => (
                    <button
                      key={`${item.rank}-${item.user.id}`}
                      type="button"
                      onClick={() => navigate(`/profile/${item.user.username}`)}
                      className={`w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-white/[0.02] ${
                        item.isCurrentUser ? 'bg-[#8B35F5]/10' : ''
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="font-mono-num text-xs font-semibold text-[#706B80] w-5">
                          {String(item.rank).padStart(2, '0')}
                        </span>
                        <UserAvatar user={item.user} size="sm" />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-sm font-semibold text-white truncate">
                              {item.label}
                            </span>
                            <RoleBadge role={item.user.role} />
                          </div>
                          <p className="text-xs text-[#706B80] tabular-nums">
                            {item.streakDays} days
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-1 text-xs font-mono-num shrink-0">
                        {item.delta > 0 ? (
                          <span className="text-emerald-400 flex items-center gap-0.5">
                            <ArrowUpRight className="w-3.5 h-3.5" />+{item.delta}
                          </span>
                        ) : item.delta < 0 ? (
                          <span className="text-rose-400 flex items-center gap-0.5">
                            <ArrowDownRight className="w-3.5 h-3.5" />
                            {item.delta}
                          </span>
                        ) : (
                          <span className="text-[#706B80] flex items-center">
                            <Minus className="w-3.5 h-3.5" />
                          </span>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </AppShell>
  );
}
