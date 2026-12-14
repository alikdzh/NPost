import { useCallback, useEffect, useState } from 'react';
import { Coins, EyeOff, X } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useNPostStore } from '../../stores/useNPostStore';
import { RoleBadge } from '../../components/badges/RoleBadge';
import type { RoleName } from '../../shared/types';
import { AdminShell } from './AdminShell';
import { NPostSelect } from '../../components/ui/NPostSelect';

interface AdminUserRow {
  id: string;
  telegramId: string;
  username: string;
  displayName: string;
  role: RoleName;
  status: 'ACTIVE' | 'SUSPENDED' | 'BANNED';
  currentStreakDays: number;
  coinBalance: number;
  isPremium: number;
}

export function AdminUsersView() {
  const { currentUser, permissions, showToast } = useNPostStore();
  const [query, setQuery] = useState('');
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [topUpTarget, setTopUpTarget] = useState<AdminUserRow | null>(null);
  const [topUpAmount, setTopUpAmount] = useState(500);
  const [topUpReason, setTopUpReason] = useState('Coin top-up via Admin');
  const [submittingTopUp, setSubmittingTopUp] = useState(false);

  const canAdjustWallet =
    currentUser?.role === 'DEVELOPER' ||
    currentUser?.role === 'ADMIN' ||
    permissions.includes('wallet.adjust');

  const load = useCallback(async () => {
    const res = await apiFetch<{ users: AdminUserRow[] }>(
      `/api/v1/admin/users?q=${encodeURIComponent(query)}`
    );
    setUsers(Array.isArray(res.users) ? res.users : []);
  }, [query]);

  useEffect(() => {
    load();
  }, [load]);

  const updateStatus = async (userId: string, status: 'ACTIVE' | 'SUSPENDED' | 'BANNED') => {
    try {
      await apiFetch(`/api/v1/admin/users/${userId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status, reason: `Status changed to ${status} from Admin Console` }),
      });
      showToast(`User status updated to ${status}`, 'success');
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Action denied.', 'error');
    }
  };

  const updateRole = async (userId: string, role: RoleName) => {
    try {
      await apiFetch(`/api/v1/admin/users/${userId}/role`, {
        method: 'PATCH',
        body: JSON.stringify({
          role,
          reason: `Role assigned to ${role} via User Management`,
          developerConfirmationCode: role === 'DEVELOPER' ? 'CONFIRM-DEVELOPER' : undefined,
        }),
      });
      showToast(`Role updated to ${role}`, 'success');
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Role assignment denied.', 'error');
    }
  };

  const handleTopUpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!topUpTarget || submittingTopUp) return;
    setSubmittingTopUp(true);
    try {
      const res = await apiFetch<{ newBalance: number }>('/api/v1/admin/wallet/adjust', {
        method: 'POST',
        body: JSON.stringify({
          userId: topUpTarget.id,
          delta: Number(topUpAmount),
          reason: topUpReason.trim() || 'Coin top-up via Admin',
        }),
      });
      showToast(
        `Updated @${topUpTarget.username} balance to ${res.newBalance.toLocaleString()} coins`,
        'success'
      );
      setTopUpTarget(null);
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Coin top-up failed.', 'error');
    } finally {
      setSubmittingTopUp(false);
    }
  };

  return (
    <AdminShell title="User Management">
      <div className="space-y-4">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by username, display name, or Telegram ID..."
          className="w-full max-w-md bg-[#181525] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
        />

        <div className="npost-card rounded-2xl overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-white/[0.08] text-[#706B80] uppercase">
              <tr>
                <th className="px-4 py-3">User</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Streak</th>
                <th className="px-4 py-3 text-right">Coins</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/[0.06]">
              {users.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-sm text-[#706B80]">
                    No registered users found yet.
                  </td>
                </tr>
              ) : (
                users.map((u) => (
                  <tr key={u.id} className="hover:bg-white/[0.02]">
                    <td className="px-4 py-3">
                      <p className="font-semibold text-white">{u.displayName}</p>
                      <p className="text-[#706B80]">
                        @{u.username} · TG {u.telegramId}
                      </p>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <RoleBadge role={u.role} />
                        {(currentUser?.role === 'DEVELOPER' || currentUser?.role === 'ADMIN') && (
                          <NPostSelect
                            ariaLabel={`Change role for ${u.username}`}
                            value={u.role}
                            onChange={(val) => updateRole(u.id, val as RoleName)}
                            buttonClassName="px-2 py-1 text-[11px]"
                            options={[
                              { value: 'USER', label: 'USER' },
                              { value: 'SUPPORT', label: 'SUPPORT' },
                              { value: 'MODERATOR', label: 'MODERATOR' },
                              { value: 'ADMIN', label: 'ADMIN' },
                              ...(currentUser?.role === 'DEVELOPER'
                                ? [{ value: 'DEVELOPER' as RoleName, label: 'DEVELOPER' }]
                                : []),
                            ]}
                          />
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`font-semibold ${
                          u.status === 'ACTIVE'
                            ? 'text-emerald-400'
                            : u.status === 'SUSPENDED'
                              ? 'text-amber-400'
                              : 'text-rose-400'
                        }`}
                      >
                        {u.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono-num">{u.currentStreakDays}d</td>
                    <td className="px-4 py-3 text-right font-mono-num">
                      {u.coinBalance.toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {canAdjustWallet && (
                          <button
                            type="button"
                            onClick={() => {
                              setTopUpTarget(u);
                              setTopUpAmount(500);
                              setTopUpReason('Coin top-up via Admin');
                            }}
                            className="px-2.5 py-1 rounded-lg bg-[#8B35F5]/20 text-[#D4A6FF] border border-[#B14AFF]/40 inline-flex items-center gap-1 hover:bg-[#8B35F5]/30"
                          >
                            <Coins className="w-3 h-3" />
                            <span>Top Up</span>
                          </button>
                        )}
                        {u.status !== 'ACTIVE' ? (
                          <button
                            type="button"
                            onClick={() => updateStatus(u.id, 'ACTIVE')}
                            className="px-2.5 py-1 rounded-lg bg-emerald-600/20 text-emerald-300 border border-emerald-500/30"
                          >
                            Restore
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => updateStatus(u.id, 'SUSPENDED')}
                              className="px-2.5 py-1 rounded-lg bg-amber-600/20 text-amber-300 border border-amber-500/30"
                            >
                              Suspend
                            </button>
                            <button
                              type="button"
                              onClick={() => updateStatus(u.id, 'BANNED')}
                              className="px-2.5 py-1 rounded-lg bg-rose-600/20 text-rose-300 border border-rose-500/30"
                            >
                              Ban
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Quick Admin Coin Top-Up Modal */}
      {topUpTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Top up user coins"
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleTopUpSubmit}
            className="w-full max-w-md bg-[#12101C] border border-white/15 rounded-3xl p-5 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-base font-bold text-white">Top Up User Coins</h2>
                <p className="text-xs text-[#A5A0B5]">
                  @{topUpTarget.username} · Current balance: {topUpTarget.coinBalance.toLocaleString()} coins
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTopUpTarget(null)}
                aria-label="Close top-up modal"
                className="w-8 h-8 rounded-xl bg-[#181525] text-[#A5A0B5] hover:text-white flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2">
              <span className="block text-xs text-[#A5A0B5]">Quick amount presets</span>
              <div className="flex flex-wrap gap-2">
                {[100, 500, 1000, 5000, 10000].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setTopUpAmount(preset)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-mono-num font-semibold border transition-colors ${
                      topUpAmount === preset
                        ? 'npost-gradient text-white border-transparent'
                        : 'bg-[#181525] border-white/10 text-[#A5A0B5] hover:text-white'
                    }`}
                  >
                    +{preset.toLocaleString()}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="modal-topup-amount" className="block text-xs text-[#A5A0B5] mb-1">
                Coins amount (positive to top up, negative to deduct)
              </label>
              <input
                id="modal-topup-amount"
                type="number"
                required
                value={topUpAmount}
                onChange={(e) => setTopUpAmount(Number(e.target.value))}
                className="w-full bg-[#181525] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-mono-num"
              />
            </div>

            <div>
              <label htmlFor="modal-topup-reason" className="block text-xs text-[#A5A0B5] mb-1">
                Audit note / top-up reference
              </label>
              <input
                id="modal-topup-reason"
                type="text"
                required
                minLength={3}
                value={topUpReason}
                onChange={(e) => setTopUpReason(e.target.value)}
                className="w-full bg-[#181525] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
              />
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setTopUpTarget(null)}
                className="flex-1 py-2.5 rounded-xl bg-[#181525] text-xs font-semibold text-[#A5A0B5]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingTopUp || topUpAmount === 0}
                className="flex-1 py-2.5 rounded-xl npost-gradient text-xs font-semibold text-white disabled:opacity-50"
              >
                {submittingTopUp ? 'Processing...' : 'Confirm Top Up'}
              </button>
            </div>
          </form>
        </div>
      )}
    </AdminShell>
  );
}

export function AdminModerationView({ tab = 'posts' }: { tab?: 'posts' | 'reports' }) {
  const { showToast } = useNPostStore();
  const [posts, setPosts] = useState<
    {
      id: string;
      content: string;
      moderationStatus: 'VISIBLE' | 'HIDDEN' | 'REMOVED';
      isAnonymous?: boolean;
      authorId?: string;
      username: string;
      displayName: string;
      authorTelegramId?: string;
      authorRole?: RoleName;
      viewsCount: number;
    }[]
  >([]);
  const [reports, setReports] = useState<
    {
      id: string;
      target_type: string;
      target_id: string;
      reason: string;
      status: string;
      reporterUsername: string;
    }[]
  >([]);

  const load = useCallback(async () => {
    if (tab === 'posts') {
      const res = await apiFetch<{ posts: typeof posts }>('/api/v1/admin/posts');
      setPosts(Array.isArray(res.posts) ? res.posts : []);
    } else {
      const res = await apiFetch<{ reports: typeof reports }>('/api/v1/admin/reports');
      setReports(Array.isArray(res.reports) ? res.reports : []);
    }
  }, [tab]);

  useEffect(() => {
    load();
  }, [load]);

  const moderatePost = async (id: string, status: 'VISIBLE' | 'HIDDEN' | 'REMOVED') => {
    await apiFetch(`/api/v1/admin/posts/${id}/moderate`, {
      method: 'PATCH',
      body: JSON.stringify({ status, reason: `Moderated to ${status}` }),
    });
    showToast(`Post marked ${status}`, 'success');
    await load();
  };

  const resolveReport = async (id: string, status: 'RESOLVED' | 'DISMISSED') => {
    await apiFetch(`/api/v1/admin/reports/${id}/resolve`, {
      method: 'PATCH',
      body: JSON.stringify({ status, note: `Report ${status.toLowerCase()} by moderator` }),
    });
    showToast(`Report ${status.toLowerCase()}`, 'success');
    await load();
  };

  return (
    <AdminShell title={tab === 'posts' ? 'Content Moderation' : 'Reports Queue'}>
      <div className="npost-card rounded-2xl divide-y divide-white/[0.06]">
        {tab === 'posts' ? (
          posts.length === 0 ? (
            <p className="p-8 text-center text-sm text-[#706B80]">No posts published yet.</p>
          ) : (
            posts.map((p) => (
              <div key={p.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap text-xs">
                    {p.isAnonymous && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#8B35F5]/25 border border-[#B14AFF]/45 text-[10px] font-semibold uppercase tracking-wide text-[#E2C2FF]">
                        <EyeOff className="w-3 h-3" />
                        <span>ANONYMOUS</span>
                      </span>
                    )}
                    <span className="font-semibold text-white">
                      {p.isAnonymous ? `Real author: ${p.displayName}` : p.displayName}
                    </span>
                    <span className="text-[#706B80]">
                      @{p.username}
                      {p.authorTelegramId ? ` · TG ${p.authorTelegramId}` : ''}
                    </span>
                    {p.authorRole && <RoleBadge role={p.authorRole} />}
                    <span
                      className={`font-semibold ${
                        p.moderationStatus === 'VISIBLE' ? 'text-emerald-400' : 'text-amber-400'
                      }`}
                    >
                      {p.moderationStatus}
                    </span>
                  </div>
                  <p className="text-sm text-[#A5A0B5] line-clamp-2">{p.content}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0 text-xs">
                  {p.moderationStatus !== 'VISIBLE' && (
                    <button
                      type="button"
                      onClick={() => moderatePost(p.id, 'VISIBLE')}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600/20 text-emerald-300 border border-emerald-500/30"
                    >
                      Restore
                    </button>
                  )}
                  {p.moderationStatus === 'VISIBLE' && (
                    <button
                      type="button"
                      onClick={() => moderatePost(p.id, 'HIDDEN')}
                      className="px-3 py-1.5 rounded-lg bg-amber-600/20 text-amber-300 border border-amber-500/30"
                    >
                      Hide
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => moderatePost(p.id, 'REMOVED')}
                    className="px-3 py-1.5 rounded-lg bg-rose-600/20 text-rose-300 border border-rose-500/30"
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))
          )
        ) : reports.length === 0 ? (
          <p className="p-8 text-center text-sm text-[#706B80]">No moderation reports in queue.</p>
        ) : (
          reports.map((r) => (
            <div key={r.id} className="p-4 flex items-center justify-between gap-3">
              <div className="space-y-1">
                <p className="text-xs font-semibold text-white">
                  {r.target_type} ({r.target_id}) ·{' '}
                  <span className={r.status === 'PENDING' ? 'text-amber-400' : 'text-emerald-400'}>
                    {r.status}
                  </span>
                </p>
                <p className="text-sm text-[#A5A0B5]">{r.reason}</p>
                <p className="text-[11px] text-[#706B80]">Reported by @{r.reporterUsername}</p>
              </div>
              {r.status === 'PENDING' && (
                <div className="flex items-center gap-2 text-xs shrink-0">
                  <button
                    type="button"
                    onClick={() => resolveReport(r.id, 'RESOLVED')}
                    className="px-3 py-1.5 rounded-lg npost-gradient text-white"
                  >
                    Resolve
                  </button>
                  <button
                    type="button"
                    onClick={() => resolveReport(r.id, 'DISMISSED')}
                    className="px-3 py-1.5 rounded-lg bg-[#211B32] text-[#A5A0B5]"
                  >
                    Dismiss
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </AdminShell>
  );
}

export function AdminStreaksView() {
  const { showToast } = useNPostStore();
  const [data, setData] = useState<{
    friends: { id: string; userA: string; userB: string; current_days: number }[];
    couples: { id: string; userA: string; userB: string; current_days: number }[];
    groups: { id: string; name: string; ownerUsername: string; current_days: number; status: string }[];
  } | null>(null);

  const load = useCallback(async () => {
    const res = await apiFetch<typeof data>('/api/v1/admin/streaks');
    setData(res);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const adjust = async (type: 'FRIEND' | 'COUPLE' | 'GROUP', id: string, currentDays: number) => {
    await apiFetch(`/api/v1/admin/streaks/${type}/${id}/adjust`, {
      method: 'PATCH',
      body: JSON.stringify({
        currentDays,
        reason: 'Authorized streak restoration / correction',
      }),
    });
    showToast('Streak updated with audit record.', 'success');
    await load();
  };

  return (
    <AdminShell title="Streaks & Groups Management">
      {!data ? (
        <p className="text-sm text-[#A5A0B5]">Loading streaks...</p>
      ) : (
        <div className="space-y-6">
          <div className="npost-card rounded-2xl p-4 space-y-3">
            <h2 className="font-display text-sm font-semibold text-white">Group Streaks</h2>
            <div className="divide-y divide-white/[0.06] text-xs">
              {data.groups.length === 0 ? (
                <p className="py-4 text-[#706B80]">No group streaks created yet.</p>
              ) : (
                data.groups.map((g) => (
                  <div key={g.id} className="py-3 flex items-center justify-between gap-3">
                    <div>
                      <p className="font-semibold text-white">{g.name}</p>
                      <p className="text-[#706B80]">
                        Owner @{g.ownerUsername} · {g.current_days} days · {g.status}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => adjust('GROUP', g.id, g.current_days + 1)}
                      className="px-3 py-1.5 rounded-lg bg-[#211B32] border border-white/10 text-white"
                    >
                      +1 Day Correction
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="npost-card rounded-2xl p-4 space-y-3">
            <h2 className="font-display text-sm font-semibold text-white">
              Friend & Couple Streaks
            </h2>
            <div className="divide-y divide-white/[0.06] text-xs">
              {data.couples.length === 0 && data.friends.length === 0 ? (
                <p className="py-4 text-[#706B80]">No friend or couple streaks active yet.</p>
              ) : (
                <>
                  {data.couples.map((c) => (
                    <div key={c.id} className="py-3 flex items-center justify-between gap-3">
                      <div>
                        <p className="font-semibold text-white">
                          Couple: @{c.userA} × @{c.userB}
                        </p>
                        <p className="text-[#706B80] font-mono-num">{c.current_days} days</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => adjust('COUPLE', c.id, c.current_days + 1)}
                        className="px-3 py-1.5 rounded-lg bg-[#211B32] border border-white/10 text-white"
                      >
                        +1 Day Correction
                      </button>
                    </div>
                  ))}
                  {data.friends.map((f) => (
                    <div key={f.id} className="py-3 flex items-center justify-between gap-3">
                      <div>
                        <p className="font-semibold text-white">
                          Friend: @{f.userA} × @{f.userB}
                        </p>
                        <p className="text-[#706B80] font-mono-num">{f.current_days} days</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => adjust('FRIEND', f.id, f.current_days + 1)}
                        className="px-3 py-1.5 rounded-lg bg-[#211B32] border border-white/10 text-white"
                      >
                        +1 Day Correction
                      </button>
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </AdminShell>
  );
}
