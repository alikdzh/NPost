import { useCallback, useEffect, useState } from 'react';
import { Check, Coins, EyeOff, Flame, Pencil, Search, X } from 'lucide-react';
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

interface AdminStreakPairRow {
  id: string;
  userA: string;
  userB: string;
  userADisplayName?: string;
  userBDisplayName?: string;
  userATelegramId?: string;
  userBTelegramId?: string;
  current_days: number;
  longest_days?: number;
  status?: string;
}

interface AdminStreakGroupRow {
  id: string;
  name: string;
  ownerUsername: string;
  current_days: number;
  longest_days?: number;
  status: string;
}

export function AdminStreaksView() {
  const { showToast } = useNPostStore();
  const [data, setData] = useState<{
    friends: AdminStreakPairRow[];
    couples: AdminStreakPairRow[];
    groups: AdminStreakGroupRow[];
  } | null>(null);
  const [allUsers, setAllUsers] = useState<AdminUserRow[]>([]);

  // Create / override pair streak form state
  const [streakType, setStreakType] = useState<'FRIEND' | 'COUPLE'>('FRIEND');
  const [userAInput, setUserAInput] = useState('');
  const [userBInput, setUserBInput] = useState('');
  const [userAFocused, setUserAFocused] = useState(false);
  const [userBFocused, setUserBFocused] = useState(false);
  const [daysInput, setDaysInput] = useState<number>(30);
  const [longestDaysInput, setLongestDaysInput] = useState<string>('');
  const [pairStatus, setPairStatus] = useState<'ACTIVE' | 'FROZEN' | 'PENDING' | 'BROKEN'>('ACTIVE');
  const [markCompletedToday, setMarkCompletedToday] = useState(false);
  const [pairReason, setPairReason] = useState('Admin streak setup / restoration');
  const [submittingPair, setSubmittingPair] = useState(false);

  // Inline edit state for existing rows
  const [editingRow, setEditingRow] = useState<{
    type: 'FRIEND' | 'COUPLE' | 'GROUP';
    id: string;
    days: number;
    reason: string;
  } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const load = useCallback(async () => {
    const [streaksRes, usersRes] = await Promise.all([
      apiFetch<typeof data>('/api/v1/admin/streaks'),
      apiFetch<{ users: AdminUserRow[] }>('/api/v1/admin/users?q=').catch(() => ({ users: [] })),
    ]);
    setData(streaksRes);
    setAllUsers(Array.isArray(usersRes.users) ? usersRes.users : []);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const filterUserSuggestions = (raw: string, excludeRaw: string) => {
    const q = raw.trim().replace(/^@+/, '').toLowerCase();
    const excludeClean = excludeRaw.trim().replace(/^@+/, '').toLowerCase();
    return allUsers
      .filter((u) => {
        if (
          excludeClean &&
          (u.username.toLowerCase() === excludeClean ||
            u.telegramId === excludeRaw.trim() ||
            u.id === excludeRaw.trim())
        ) {
          return false;
        }
        if (!q) return true;
        return (
          u.username.toLowerCase().includes(q) ||
          u.displayName.toLowerCase().includes(q) ||
          u.telegramId.includes(q) ||
          u.id.toLowerCase().includes(q)
        );
      })
      .slice(0, 6);
  };

  const resolveMatchedUser = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const clean = trimmed.replace(/^@+/, '').toLowerCase();
    return (
      allUsers.find(
        (u) => u.id === trimmed || u.telegramId === trimmed || u.username.toLowerCase() === clean
      ) ?? null
    );
  };

  const matchedUserA = resolveMatchedUser(userAInput);
  const matchedUserB = resolveMatchedUser(userBInput);

  const handleSetPairStreak = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingPair) return;
    if (!userAInput.trim() || !userBInput.trim()) {
      showToast('Please select or enter both User 1 and User 2.', 'error');
      return;
    }
    if (!Number.isInteger(daysInput) || daysInput < 1) {
      showToast('Streak count must be at least 1 day.', 'error');
      return;
    }

    setSubmittingPair(true);
    try {
      const parsedLongest = longestDaysInput.trim() ? Number(longestDaysInput.trim()) : undefined;
      const res = await apiFetch<{
        ok: boolean;
        created: boolean;
        currentDays: number;
      }>('/api/v1/admin/streaks/pair', {
        method: 'POST',
        body: JSON.stringify({
          streakType,
          userAIdentifier: userAInput.trim(),
          userBIdentifier: userBInput.trim(),
          currentDays: daysInput,
          longestDays:
            parsedLongest && Number.isFinite(parsedLongest) ? parsedLongest : undefined,
          status: pairStatus,
          markCompletedToday,
          reason: pairReason.trim() || 'Admin streak setup / restoration',
        }),
      });
      showToast(
        res.created
          ? `Created ${streakType.toLowerCase()} streak (${res.currentDays} days).`
          : `Updated ${streakType.toLowerCase()} streak to ${res.currentDays} days.`,
        'success'
      );
      setUserAInput('');
      setUserBInput('');
      setLongestDaysInput('');
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to set streak.', 'error');
    } finally {
      setSubmittingPair(false);
    }
  };

  const adjust = async (
    type: 'FRIEND' | 'COUPLE' | 'GROUP',
    id: string,
    currentDays: number,
    reason = 'Authorized streak restoration / correction'
  ) => {
    await apiFetch(`/api/v1/admin/streaks/${type}/${id}/adjust`, {
      method: 'PATCH',
      body: JSON.stringify({
        currentDays,
        reason,
      }),
    });
    showToast('Streak updated with audit record.', 'success');
    await load();
  };

  const handleSaveInlineEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRow || savingEdit) return;
    setSavingEdit(true);
    try {
      await adjust(
        editingRow.type,
        editingRow.id,
        editingRow.days,
        editingRow.reason.trim() || 'Authorized streak count adjustment'
      );
      setEditingRow(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update streak.', 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  const renderEditRowControls = (
    type: 'FRIEND' | 'COUPLE' | 'GROUP',
    id: string,
    currentDays: number
  ) => {
    const isEditing = editingRow?.type === type && editingRow?.id === id;
    if (isEditing && editingRow) {
      return (
        <form onSubmit={handleSaveInlineEdit} className="flex flex-wrap items-center gap-2">
          <input
            type="number"
            min={0}
            max={10000}
            aria-label="Edit streak days"
            value={editingRow.days}
            onChange={(e) =>
              setEditingRow((prev) => (prev ? { ...prev, days: Number(e.target.value) } : null))
            }
            className="w-24 bg-[#181525] border border-[#B14AFF]/50 rounded-lg px-2.5 py-1.5 text-xs text-white font-mono-num"
          />
          <button
            type="submit"
            disabled={savingEdit}
            className="px-2.5 py-1.5 rounded-lg npost-gradient text-xs font-semibold text-white inline-flex items-center gap-1"
          >
            <Check className="w-3.5 h-3.5" />
            <span>{savingEdit ? 'Saving...' : 'Save'}</span>
          </button>
          <button
            type="button"
            onClick={() => setEditingRow(null)}
            className="px-2.5 py-1.5 rounded-lg bg-[#181525] border border-white/10 text-xs text-[#A5A0B5]"
          >
            Cancel
          </button>
        </form>
      );
    }

    return (
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={() =>
            setEditingRow({
              type,
              id,
              days: currentDays,
              reason: 'Authorized streak count adjustment',
            })
          }
          className="px-2.5 py-1.5 rounded-lg bg-[#181525] border border-white/10 hover:border-[#B14AFF]/40 text-white inline-flex items-center gap-1"
        >
          <Pencil className="w-3 h-3 text-[#B14AFF]" />
          <span>Edit Days</span>
        </button>
        <button
          type="button"
          onClick={() => adjust(type, id, currentDays + 1)}
          className="px-2.5 py-1.5 rounded-lg bg-[#211B32] border border-white/10 text-white"
        >
          +1 Day
        </button>
      </div>
    );
  };

  return (
    <AdminShell title="Streaks & Groups Management">
      {!data ? (
        <p className="text-sm text-[#A5A0B5]">Loading streaks...</p>
      ) : (
        <div className="space-y-6">
          {/* Set / Create Pair Streak Card */}
          <form onSubmit={handleSetPairStreak} className="npost-card rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-sm font-semibold text-white flex items-center gap-2">
                  <Flame className="w-4 h-4 text-[#B14AFF]" />
                  <span>Set / Create Streak Antar User</span>
                </h2>
                <p className="text-xs text-[#706B80] mt-0.5">
                  Create a new Friend or Couple streak between two users or overwrite an existing
                  pair’s streak count.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#12101C] border border-white/[0.08]">
                {(['FRIEND', 'COUPLE'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    aria-pressed={streakType === t}
                    onClick={() => {
                      setStreakType(t);
                      setPairStatus('ACTIVE');
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      streakType === t
                        ? 'npost-gradient text-white'
                        : 'text-[#A5A0B5] hover:text-white'
                    }`}
                  >
                    {t === 'FRIEND' ? 'Friend Streak' : 'Couple Streak'}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid md:grid-cols-2 gap-4">
              {/* User 1 picker */}
              <div className="relative space-y-1.5">
                <label
                  htmlFor="admin-streak-user-a"
                  className="block text-[11px] font-semibold tracking-wider uppercase text-[#706B80]"
                >
                  User 1 (@username, Telegram ID, or Name)
                </label>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#706B80] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="admin-streak-user-a"
                    type="text"
                    value={userAInput}
                    onFocus={() => setUserAFocused(true)}
                    onBlur={() => window.setTimeout(() => setUserAFocused(false), 150)}
                    onChange={(e) => setUserAInput(e.target.value)}
                    placeholder="e.g. @username or Telegram ID"
                    required
                    className="w-full bg-[#181525] border border-white/10 rounded-xl pl-8 pr-8 py-2.5 text-xs text-white placeholder-[#706B80] focus:outline-none focus:border-[#B14AFF]"
                  />
                  {userAInput && (
                    <button
                      type="button"
                      aria-label="Clear User 1"
                      onClick={() => setUserAInput('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#706B80] hover:text-white"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                {matchedUserA && (
                  <p className="text-[11px] text-emerald-300 font-mono-num">
                    Selected: {matchedUserA.displayName} (@{matchedUserA.username} · TG{' '}
                    {matchedUserA.telegramId})
                  </p>
                )}
                {userAFocused && filterUserSuggestions(userAInput, userBInput).length > 0 && (
                  <div className="absolute left-0 right-0 z-30 mt-1 rounded-xl bg-[#161224] border border-white/15 shadow-2xl max-h-48 overflow-y-auto divide-y divide-white/[0.06]">
                    {filterUserSuggestions(userAInput, userBInput).map((u) => (
                      <button
                        key={u.id}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setUserAInput(u.username);
                          setUserAFocused(false);
                        }}
                        className="w-full px-3 py-2 text-left hover:bg-[#211B32] flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="text-white font-medium truncate">
                          {u.displayName}{' '}
                          <span className="text-[#A5A0B5]">@{u.username}</span>
                        </span>
                        <span className="text-[11px] text-[#706B80] font-mono-num shrink-0">
                          ID: {u.telegramId}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* User 2 picker */}
              <div className="relative space-y-1.5">
                <label
                  htmlFor="admin-streak-user-b"
                  className="block text-[11px] font-semibold tracking-wider uppercase text-[#706B80]"
                >
                  User 2 (@username, Telegram ID, or Name)
                </label>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#706B80] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="admin-streak-user-b"
                    type="text"
                    value={userBInput}
                    onFocus={() => setUserBFocused(true)}
                    onBlur={() => window.setTimeout(() => setUserBFocused(false), 150)}
                    onChange={(e) => setUserBInput(e.target.value)}
                    placeholder="e.g. @partner or Telegram ID"
                    required
                    className="w-full bg-[#181525] border border-white/10 rounded-xl pl-8 pr-8 py-2.5 text-xs text-white placeholder-[#706B80] focus:outline-none focus:border-[#B14AFF]"
                  />
                  {userBInput && (
                    <button
                      type="button"
                      aria-label="Clear User 2"
                      onClick={() => setUserBInput('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#706B80] hover:text-white"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                {matchedUserB && (
                  <p className="text-[11px] text-emerald-300 font-mono-num">
                    Selected: {matchedUserB.displayName} (@{matchedUserB.username} · TG{' '}
                    {matchedUserB.telegramId})
                  </p>
                )}
                {userBFocused && filterUserSuggestions(userBInput, userAInput).length > 0 && (
                  <div className="absolute left-0 right-0 z-30 mt-1 rounded-xl bg-[#161224] border border-white/15 shadow-2xl max-h-48 overflow-y-auto divide-y divide-white/[0.06]">
                    {filterUserSuggestions(userBInput, userAInput).map((u) => (
                      <button
                        key={u.id}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setUserBInput(u.username);
                          setUserBFocused(false);
                        }}
                        className="w-full px-3 py-2 text-left hover:bg-[#211B32] flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="text-white font-medium truncate">
                          {u.displayName}{' '}
                          <span className="text-[#A5A0B5]">@{u.username}</span>
                        </span>
                        <span className="text-[11px] text-[#706B80] font-mono-num shrink-0">
                          ID: {u.telegramId}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="grid sm:grid-cols-3 gap-3 items-end">
              <div>
                <label
                  htmlFor="admin-streak-days"
                  className="block text-[11px] font-semibold tracking-wider uppercase text-[#706B80] mb-1.5"
                >
                  Streak Count (Days)
                </label>
                <input
                  id="admin-streak-days"
                  type="number"
                  min={1}
                  max={10000}
                  required
                  value={daysInput}
                  onChange={(e) => setDaysInput(Number(e.target.value))}
                  className="w-full bg-[#181525] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-mono-num"
                />
              </div>

              <div>
                <label
                  htmlFor="admin-streak-longest"
                  className="block text-[11px] font-semibold tracking-wider uppercase text-[#706B80] mb-1.5"
                >
                  Longest Streak (Optional)
                </label>
                <input
                  id="admin-streak-longest"
                  type="number"
                  min={1}
                  max={10000}
                  placeholder={String(Math.max(1, daysInput || 1))}
                  value={longestDaysInput}
                  onChange={(e) => setLongestDaysInput(e.target.value)}
                  className="w-full bg-[#181525] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-mono-num placeholder:text-[#706B80]"
                />
              </div>

              <div>
                <span className="block text-[11px] font-semibold tracking-wider uppercase text-[#706B80] mb-1.5">
                  Streak Status
                </span>
                <NPostSelect
                  ariaLabel="Pair streak status"
                  value={pairStatus}
                  onChange={(val) =>
                    setPairStatus(val as 'ACTIVE' | 'FROZEN' | 'PENDING' | 'BROKEN')
                  }
                  className="w-full"
                  buttonClassName="w-full"
                  align="left"
                  options={
                    streakType === 'FRIEND'
                      ? [
                          { value: 'ACTIVE', label: 'ACTIVE' },
                          { value: 'FROZEN', label: 'FROZEN' },
                          { value: 'BROKEN', label: 'BROKEN' },
                        ]
                      : [
                          { value: 'ACTIVE', label: 'ACTIVE' },
                          { value: 'PENDING', label: 'PENDING' },
                          { value: 'BROKEN', label: 'BROKEN' },
                        ]
                  }
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] text-[#706B80]">Quick days:</span>
              {[7, 30, 60, 100, 365].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setDaysInput(preset)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-mono-num border transition-colors ${
                    daysInput === preset
                      ? 'npost-gradient text-white border-transparent'
                      : 'bg-[#181525] border-white/10 text-[#A5A0B5] hover:text-white'
                  }`}
                >
                  {preset}d
                </button>
              ))}
            </div>

            <div className="grid sm:grid-cols-2 gap-3 items-center">
              <div>
                <label
                  htmlFor="admin-streak-reason"
                  className="block text-[11px] font-semibold tracking-wider uppercase text-[#706B80] mb-1.5"
                >
                  Audit Note / Reason
                </label>
                <input
                  id="admin-streak-reason"
                  type="text"
                  required
                  minLength={3}
                  value={pairReason}
                  onChange={(e) => setPairReason(e.target.value)}
                  className="w-full bg-[#181525] border border-white/10 rounded-xl px-3.5 py-2.5 text-xs text-white"
                />
              </div>

              <label className="flex items-center gap-2.5 p-3 rounded-xl bg-[#12101C] border border-white/[0.06] cursor-pointer text-xs text-[#A5A0B5] sm:mt-5">
                <input
                  id="admin-streak-checked-today"
                  type="checkbox"
                  checked={markCompletedToday}
                  onChange={(e) => setMarkCompletedToday(e.target.checked)}
                  className="accent-[#8B35F5]"
                />
                <span>Mark today as already checked in (2/2 today)</span>
              </label>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={submittingPair}
                className="px-5 py-2.5 rounded-xl npost-gradient disabled:opacity-50 text-xs font-semibold text-white inline-flex items-center gap-2"
              >
                <Flame className="w-4 h-4" />
                <span>{submittingPair ? 'Saving Streak...' : 'Set Streak'}</span>
              </button>
            </div>
          </form>

          <div className="npost-card rounded-2xl p-4 space-y-3">
            <h2 className="font-display text-sm font-semibold text-white">Group Streaks</h2>
            <div className="divide-y divide-white/[0.06] text-xs">
              {data.groups.length === 0 ? (
                <p className="py-4 text-[#706B80]">No group streaks created yet.</p>
              ) : (
                data.groups.map((g) => (
                  <div
                    key={g.id}
                    className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div>
                      <p className="font-semibold text-white">{g.name}</p>
                      <p className="text-[#706B80]">
                        Owner @{g.ownerUsername} ·{' '}
                        <span className="font-mono-num text-[#A5A0B5]">{g.current_days} days</span>{' '}
                        · {g.status}
                      </p>
                    </div>
                    {renderEditRowControls('GROUP', g.id, g.current_days)}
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
                    <div
                      key={c.id}
                      className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div>
                        <p className="font-semibold text-white">
                          Couple: @{c.userA} × @{c.userB}
                        </p>
                        <p className="text-[#706B80] font-mono-num">
                          {c.current_days} days
                          {c.longest_days ? ` (best ${c.longest_days}d)` : ''}
                          {c.status ? ` · ${c.status}` : ''}
                        </p>
                      </div>
                      {renderEditRowControls('COUPLE', c.id, c.current_days)}
                    </div>
                  ))}
                  {data.friends.map((f) => (
                    <div
                      key={f.id}
                      className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div>
                        <p className="font-semibold text-white">
                          Friend: @{f.userA} × @{f.userB}
                        </p>
                        <p className="text-[#706B80] font-mono-num">
                          {f.current_days} days
                          {f.longest_days ? ` (best ${f.longest_days}d)` : ''}
                          {f.status ? ` · ${f.status}` : ''}
                        </p>
                      </div>
                      {renderEditRowControls('FRIEND', f.id, f.current_days)}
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
