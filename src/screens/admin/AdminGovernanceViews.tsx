import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { useNPostStore } from '../../stores/useNPostStore';
import type { PermissionKey, RoleName } from '../../shared/types';
import { AdminShell } from './AdminShell';
import { NPostSelect } from '../../components/ui/NPostSelect';

export function AdminEconomyView({ mode = 'wallet' }: { mode?: 'gifts' | 'wallet' }) {
  const { showToast, permissions, currentUser } = useNPostStore();
  const [data, setData] = useState<{
    gifts: { id: string; name: string; coin_price: number; category: string; enabled: number }[];
    transactions: { id: string; username: string; type: string; amount: number; title: string; created_at: string }[];
  } | null>(null);
  const [userOptions, setUserOptions] = useState<
    { id: string; username: string; displayName: string; telegramId: string; coinBalance: number }[]
  >([]);
  const [adjustUserId, setAdjustUserId] = useState('');
  const [adjustDelta, setAdjustDelta] = useState(500);
  const [adjustReason, setAdjustReason] = useState('Coin top-up via Admin');
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    const [econRes, usersRes] = await Promise.all([
      apiFetch<typeof data>('/api/v1/admin/economy'),
      apiFetch<{ users: typeof userOptions }>('/api/v1/admin/users').catch(() => ({ users: [] })),
    ]);
    setData(econRes);
    setUserOptions(Array.isArray(usersRes.users) ? usersRes.users : []);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const canAdjustWallet =
    currentUser?.role === 'DEVELOPER' ||
    currentUser?.role === 'ADMIN' ||
    permissions.includes('wallet.adjust');

  const handleAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustUserId.trim() || submitting) return;
    setSubmitting(true);
    try {
      const res = await apiFetch<{
        targetUser?: { username: string };
        newBalance?: number;
      }>('/api/v1/admin/wallet/adjust', {
        method: 'POST',
        body: JSON.stringify({
          userId: adjustUserId.trim(),
          delta: Number(adjustDelta),
          reason: adjustReason.trim() || 'Coin top-up via Admin',
        }),
      });
      setAdjustReason('Coin top-up via Admin');
      const who = res.targetUser?.username ? `@${res.targetUser.username}` : adjustUserId.trim();
      showToast(
        res.newBalance !== undefined
          ? `Top-up applied to ${who}. Balance: ${res.newBalance.toLocaleString()} coins`
          : 'Wallet ledger updated.',
        'success'
      );
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Wallet adjustment denied.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AdminShell title={mode === 'gifts' ? 'Gift Catalog & Economy' : 'Wallet & Coins'}>
      <div className="space-y-6">
        {canAdjustWallet && (
          <form onSubmit={handleAdjust} className="npost-card rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-sm font-semibold text-white">
                  Admin Coin Top-Up & Wallet Adjustment
                </h2>
                <p className="text-xs text-[#706B80]">
                  Input coins to any user by selecting them or entering @username / Telegram ID.
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {[100, 500, 1000, 5000, 10000].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setAdjustDelta(preset)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-mono-num font-semibold border transition-colors ${
                      adjustDelta === preset
                        ? 'npost-gradient text-white border-transparent'
                        : 'bg-[#12101C] border-white/10 text-[#A5A0B5] hover:text-white'
                    }`}
                  >
                    +{preset.toLocaleString()}
                  </button>
                ))}
              </div>
            </div>

            {userOptions.length > 0 && (
              <div>
                <label className="block text-[11px] text-[#706B80] mb-1">
                  Quick pick registered user
                </label>
                <NPostSelect
                  ariaLabel="Select user to top up"
                  value={userOptions.some((u) => u.id === adjustUserId) ? adjustUserId : ''}
                  onChange={(val) => setAdjustUserId(val)}
                  align="left"
                  className="w-full"
                  buttonClassName="w-full"
                  options={[
                    { value: '', label: 'Select user or type @username / TG ID below...' },
                    ...userOptions.map((u) => ({
                      value: u.id,
                      label: `${u.displayName} (@${u.username} · ${u.coinBalance.toLocaleString()} coins)`,
                    })),
                  ]}
                />
              </div>
            )}

            <div className="grid sm:grid-cols-3 gap-3 text-xs">
              <input
                value={adjustUserId}
                onChange={(e) => setAdjustUserId(e.target.value)}
                placeholder="@username, Telegram ID, or User ID"
                required
                className="bg-[#12101C] border border-white/10 rounded-xl px-3 py-2.5 text-white"
              />
              <input
                type="number"
                value={adjustDelta}
                onChange={(e) => setAdjustDelta(Number(e.target.value))}
                placeholder="Coin amount"
                required
                className="bg-[#12101C] border border-white/10 rounded-xl px-3 py-2.5 text-white font-mono-num"
              />
              <input
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value)}
                placeholder="Top-up note / audit reason"
                required
                minLength={3}
                className="bg-[#12101C] border border-white/10 rounded-xl px-3 py-2.5 text-white"
              />
            </div>
            <button
              type="submit"
              disabled={submitting || adjustDelta === 0}
              className="px-4 py-2.5 rounded-xl npost-gradient text-xs font-semibold text-white disabled:opacity-50"
            >
              {submitting ? 'Processing...' : 'Send Coins / Update Balance'}
            </button>
          </form>
        )}

        {data && (
          <div className="npost-card rounded-2xl overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-white/[0.08] text-[#706B80] uppercase">
                <tr>
                  <th className="px-4 py-3">User</th>
                  <th className="px-4 py-3">Type</th>
                  <th className="px-4 py-3">Description</th>
                  <th className="px-4 py-3 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {data.transactions.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-10 text-center text-sm text-[#706B80]">
                      No wallet transactions recorded yet.
                    </td>
                  </tr>
                ) : (
                  data.transactions.map((tx) => (
                    <tr key={tx.id}>
                      <td className="px-4 py-3 text-white font-medium">@{tx.username}</td>
                      <td className="px-4 py-3 text-[#A5A0B5]">{tx.type}</td>
                      <td className="px-4 py-3 text-[#A5A0B5]">{tx.title}</td>
                      <td
                        className={`px-4 py-3 text-right font-mono-num font-semibold ${
                          tx.amount > 0 ? 'text-emerald-400' : 'text-rose-300'
                        }`}
                      >
                        {tx.amount > 0 ? `+${tx.amount}` : tx.amount}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </AdminShell>
  );
}

export function AdminAnnouncementsView() {
  const { showToast } = useNPostStore();
  const [announcements, setAnnouncements] = useState<
    { id: string; title: string; body: string; target_segment: string; delivered_count: number }[]
  >([]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [targetSegment, setTargetSegment] = useState<'ALL' | 'PREMIUM' | 'STAFF'>('ALL');
  const [confirmBroadcast, setConfirmBroadcast] = useState(false);

  const load = useCallback(async () => {
    const res = await apiFetch<{ announcements: typeof announcements }>('/api/v1/admin/announcements');
    setAnnouncements(res.announcements);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const publish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmBroadcast) {
      showToast('Please confirm mass broadcast safeguard first.', 'error');
      return;
    }
    const res = await apiFetch<{ deliveredCount: number }>('/api/v1/admin/announcements', {
      method: 'POST',
      body: JSON.stringify({ title, body, targetSegment, confirmBroadcast: true }),
    });
    setTitle('');
    setBody('');
    setConfirmBroadcast(false);
    showToast(`Announcement delivered to ${res.deliveredCount} accounts.`, 'success');
    await load();
  };

  return (
    <AdminShell title="Platform Announcements">
      <div className="space-y-6">
        <form onSubmit={publish} className="npost-card rounded-2xl p-5 space-y-3">
          <h2 className="font-display text-sm font-semibold text-white">Publish Announcement</h2>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Announcement title"
            required
            className="w-full bg-[#12101C] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
          />
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="Announcement message..."
            required
            rows={3}
            className="w-full bg-[#12101C] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
          />
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <NPostSelect
              ariaLabel="Target audience"
              value={targetSegment}
              onChange={(val) => setTargetSegment(val as 'ALL' | 'PREMIUM' | 'STAFF')}
              align="left"
              options={[
                { value: 'ALL', label: 'All Users' },
                { value: 'PREMIUM', label: 'Premium Subscribers' },
                { value: 'STAFF', label: 'NPost Staff Only' },
              ]}
            />
            <label className="flex items-center gap-2 text-[#A5A0B5]">
              <input
                type="checkbox"
                checked={confirmBroadcast}
                onChange={(e) => setConfirmBroadcast(e.target.checked)}
                className="accent-[#8B35F5]"
              />
              <span>Confirm broadcast notification delivery</span>
            </label>
          </div>
          <button
            type="submit"
            className="px-5 py-2.5 rounded-xl npost-gradient text-xs font-semibold text-white"
          >
            Publish Announcement
          </button>
        </form>

        <div className="npost-card rounded-2xl divide-y divide-white/[0.06]">
          {announcements.length === 0 ? (
            <p className="p-8 text-center text-sm text-[#706B80]">No announcements published yet.</p>
          ) : (
            announcements.map((a) => (
              <div key={a.id} className="p-4 flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-white">{a.title}</p>
                  <p className="text-xs text-[#A5A0B5] mt-0.5">{a.body}</p>
                </div>
                <span className="text-xs font-mono-num text-[#B14AFF] shrink-0">
                  {a.target_segment} · {a.delivered_count} sent
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </AdminShell>
  );
}

export function AdminRolesView() {
  const { showToast } = useNPostStore();
  const [data, setData] = useState<{
    allPermissions: PermissionKey[];
    rolePermissions: Record<RoleName, PermissionKey[]>;
  } | null>(null);
  const [selectedRole, setSelectedRole] = useState<'SUPPORT' | 'MODERATOR' | 'ADMIN'>('MODERATOR');

  const load = useCallback(async () => {
    const res = await apiFetch<typeof data>('/api/v1/admin/roles');
    setData(res);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const togglePerm = async (perm: PermissionKey) => {
    if (!data) return;
    const current = data.rolePermissions[selectedRole] ?? [];
    const next = current.includes(perm) ? current.filter((p) => p !== perm) : [...current, perm];
    await apiFetch('/api/v1/admin/roles/permissions', {
      method: 'PUT',
      body: JSON.stringify({
        role: selectedRole,
        permissions: next,
        reason: `Updated ${selectedRole} permissions in Developer Console`,
      }),
    });
    showToast(`Permissions updated for ${selectedRole}`, 'success');
    await load();
  };

  return (
    <AdminShell title="RBAC Roles & Permissions">
      {!data ? (
        <p className="text-sm text-[#A5A0B5]">Loading RBAC matrix...</p>
      ) : (
        <div className="space-y-5">
          <div className="flex items-center gap-2">
            {(['SUPPORT', 'MODERATOR', 'ADMIN'] as const).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setSelectedRole(r)}
                className={`px-4 py-2 rounded-xl text-xs font-semibold ${
                  selectedRole === r ? 'npost-gradient text-white' : 'bg-[#181525] text-[#A5A0B5]'
                }`}
              >
                {r}
              </button>
            ))}
          </div>

          <div className="npost-card rounded-2xl p-4 grid sm:grid-cols-2 md:grid-cols-3 gap-2.5">
            {data.allPermissions.map((perm) => {
              const checked = (data.rolePermissions[selectedRole] ?? []).includes(perm);
              return (
                <label
                  key={perm}
                  className="flex items-center gap-2.5 p-2.5 rounded-xl bg-[#12101C] border border-white/[0.06] cursor-pointer text-xs"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => togglePerm(perm)}
                    className="accent-[#8B35F5]"
                  />
                  <span className="font-mono-num text-white">{perm}</span>
                </label>
              );
            })}
          </div>
          <p className="text-xs text-[#706B80]">
            DEVELOPER privileges are immutable and can only be granted or revoked by another
            verified DEVELOPER.
          </p>
        </div>
      )}
    </AdminShell>
  );
}

export function AdminAuditLogsView() {
  const [logs, setLogs] = useState<
    {
      id: string;
      actorUsername: string;
      actor_role: string;
      action: string;
      target_entity: string;
      target_id: string;
      reason: string;
      created_at: string;
    }[]
  >([]);

  useEffect(() => {
    apiFetch<{ logs: typeof logs }>('/api/v1/admin/audit-logs').then((res) => setLogs(res.logs));
  }, []);

  return (
    <AdminShell title="Immutable Audit Logs">
      <div className="npost-card rounded-2xl overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/[0.08] text-[#706B80] uppercase">
            <tr>
              <th className="px-4 py-3">Actor</th>
              <th className="px-4 py-3">Action</th>
              <th className="px-4 py-3">Target</th>
              <th className="px-4 py-3">Reason</th>
              <th className="px-4 py-3 text-right">Timestamp</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.06]">
            {logs.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-10 text-center text-sm text-[#706B80]">
                  No administrative audit logs recorded yet.
                </td>
              </tr>
            ) : (
              logs.map((l) => (
                <tr key={l.id}>
                  <td className="px-4 py-3 text-white font-medium">
                    @{l.actorUsername} ({l.actor_role})
                  </td>
                  <td className="px-4 py-3 text-[#B14AFF] font-mono-num">{l.action}</td>
                  <td className="px-4 py-3 text-[#A5A0B5] font-mono-num">
                    {l.target_entity}:{l.target_id}
                  </td>
                  <td className="px-4 py-3 text-[#A5A0B5]">{l.reason}</td>
                  <td className="px-4 py-3 text-right font-mono-num text-[#706B80]">
                    {new Date(l.created_at).toLocaleString()}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </AdminShell>
  );
}

interface DatabaseStatsResponse {
  mode: 'mongodb' | 'sqlite-fallback';
  activeDbName: string;
  databases: {
    name: string;
    isActive: boolean;
    totalUserRecords: number;
    collections: Record<string, number>;
  }[];
}

export function AdminSystemSettingsView() {
  const { showToast } = useNPostStore();
  const [tgStatus, setTgStatus] = useState<{
    botConfigured: boolean;
    botReachable?: boolean;
    botId?: string | null;
    botError?: string | null;
    webhookSecretConfigured: boolean;
    botUsername: string;
    configuredAppUrl?: string;
    webhookUrl: string;
    pollingActive?: boolean;
    isServerless?: boolean;
    liveWebhook?: {
      url: string;
      pendingUpdateCount: number;
      lastErrorDate: string | null;
      lastErrorMessage: string | null;
    } | null;
    commands?: { command: string; description: string }[];
    recentEvents?: { updateId: number; eventType: string; processedAt: string }[];
  } | null>(null);
  const [webhookBaseUrl, setWebhookBaseUrl] = useState('');
  const [settings, setSettings] = useState<{ key: string; value: string }[]>([]);
  const [dbStats, setDbStats] = useState<DatabaseStatsResponse | null>(null);
  const [wipeScope, setWipeScope] = useState<'all_cluster_dbs' | 'active'>('all_cluster_dbs');
  const [wipeConfirm, setWipeConfirm] = useState('');
  const [wiping, setWiping] = useState(false);
  const [syncingCommands, setSyncingCommands] = useState(false);
  const [registeringWebhook, setRegisteringWebhook] = useState(false);
  const [enablingPolling, setEnablingPolling] = useState(false);
  const [testingBot, setTestingBot] = useState(false);

  const loadAll = useCallback(async () => {
    const [tg, st, stats] = await Promise.all([
      apiFetch<typeof tgStatus>('/api/v1/telegram/status'),
      apiFetch<{ settings: typeof settings }>('/api/v1/admin/settings'),
      apiFetch<DatabaseStatsResponse>('/api/v1/admin/database/stats').catch(() => null),
    ]);
    setTgStatus(tg);
    if (tg) {
      const origin = typeof window !== 'undefined' && window.location.origin.startsWith('https://')
        ? window.location.origin
        : '';
      setWebhookBaseUrl((prev) => prev || tg.configuredAppUrl || origin);
    }
    setSettings(st.settings);
    if (stats) setDbStats(stats);
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const saveSetting = async (key: string, value: string) => {
    await apiFetch('/api/v1/admin/settings', {
      method: 'PUT',
      body: JSON.stringify({ key, value }),
    });
    showToast(`Saved ${key}`, 'success');
  };

  const handleWipeDatabase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (wipeConfirm.trim() !== 'WIPE-ALL-DATA' || wiping) return;
    setWiping(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        wipedDatabases: string[];
        stats: DatabaseStatsResponse;
      }>('/api/v1/admin/database/wipe', {
        method: 'POST',
        body: JSON.stringify({
          confirmation: 'WIPE-ALL-DATA',
          scope: wipeScope,
          resetCatalogs: false,
        }),
      });
      setDbStats(res.stats);
      setWipeConfirm('');
      showToast(
        `Wiped all user & demo records in: ${res.wipedDatabases.join(', ')}`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Database wipe failed.', 'error');
    } finally {
      setWiping(false);
    }
  };

  const handleSyncCommands = async () => {
    if (syncingCommands) return;
    setSyncingCommands(true);
    try {
      const res = await apiFetch<{ ok: boolean; commandCount?: number; commands?: unknown[] }>(
        '/api/v1/telegram/setup-commands',
        { method: 'POST' }
      );
      const count = res.commandCount ?? res.commands?.length ?? 0;
      showToast(`Synced ${count} Telegram bot commands.`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to sync bot commands.', 'error');
    } finally {
      setSyncingCommands(false);
    }
  };

  const handleRegisterWebhook = async () => {
    if (registeringWebhook) return;
    setRegisteringWebhook(true);
    try {
      const res = await apiFetch<{ ok: boolean; webhookUrl: string }>(
        '/api/v1/telegram/setup-webhook',
        {
          method: 'POST',
          body: JSON.stringify({ appUrl: webhookBaseUrl.trim() || undefined }),
        }
      );
      showToast(`Registered webhook: ${res.webhookUrl}`, 'success');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to register webhook.', 'error');
    } finally {
      setRegisteringWebhook(false);
    }
  };

  const handleEnablePolling = async () => {
    if (enablingPolling) return;
    setEnablingPolling(true);
    try {
      await apiFetch<{ ok: boolean; pollingActive: boolean }>(
        '/api/v1/telegram/setup-polling',
        { method: 'POST' }
      );
      showToast('Switched bot to getUpdates polling mode.', 'success');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to enable polling.', 'error');
    } finally {
      setEnablingPolling(false);
    }
  };

  const handleTestBot = async () => {
    if (testingBot) return;
    setTestingBot(true);
    try {
      const res = await apiFetch<{ ok: boolean; chatId: string }>('/api/v1/telegram/test-bot', {
        method: 'POST',
      });
      showToast(`Sent test DM to Telegram ID ${res.chatId}`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Test bot message failed.', 'error');
    } finally {
      setTestingBot(false);
    }
  };

  return (
    <AdminShell title="System & Telegram Configuration">
      <div className="space-y-6">
        {tgStatus && (
          <div className="npost-card rounded-2xl p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-sm font-semibold text-white">
                  Telegram Bot & Webhook Integration
                </h2>
                <p className="text-[#706B80] mt-0.5">
                  Delivery mode:{' '}
                  <span className="text-white font-medium">
                    {tgStatus.pollingActive
                      ? 'Node Long-Polling (getUpdates)'
                      : tgStatus.liveWebhook?.url
                        ? 'Webhook Active'
                        : 'Inactive (Webhook not registered)'}
                  </span>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleSyncCommands}
                  disabled={!tgStatus.botConfigured || syncingCommands}
                  className="px-3 py-1.5 rounded-lg npost-gradient disabled:opacity-40 text-white font-semibold"
                >
                  {syncingCommands ? 'Syncing...' : 'Sync Commands'}
                </button>
                <button
                  type="button"
                  onClick={handleTestBot}
                  disabled={!tgStatus.botConfigured || testingBot}
                  className="px-3 py-1.5 rounded-lg bg-[#181525] border border-white/10 hover:border-[#B14AFF]/50 disabled:opacity-40 text-white font-semibold"
                >
                  {testingBot ? 'Sending...' : 'Send Test DM'}
                </button>
                {!tgStatus.isServerless && (
                  <button
                    type="button"
                    onClick={handleEnablePolling}
                    disabled={!tgStatus.botConfigured || enablingPolling || Boolean(tgStatus.pollingActive)}
                    className="px-3 py-1.5 rounded-lg bg-[#181525] border border-white/10 hover:border-[#B14AFF]/50 disabled:opacity-40 text-white font-semibold"
                  >
                    {tgStatus.pollingActive
                      ? 'Polling Active'
                      : enablingPolling
                        ? 'Starting...'
                        : 'Use Polling'}
                  </button>
                )}
              </div>
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              <div className="p-3 rounded-xl bg-[#12101C] border border-white/[0.06]">
                <p className="text-[#706B80]">Bot Connection Status</p>
                <p className="font-semibold text-white mt-1">
                  {!tgStatus.botConfigured
                    ? 'Unset (configure TELEGRAM_BOT_TOKEN in Secrets)'
                    : tgStatus.botReachable
                      ? `Online (${tgStatus.botUsername ? `@${tgStatus.botUsername}` : tgStatus.botId || 'Connected'})`
                      : `Token set, API error: ${tgStatus.botError || 'Unreachable'}`}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-[#12101C] border border-white/[0.06]">
                <p className="text-[#706B80]">
                  Live Telegram Webhook{' '}
                  {tgStatus.liveWebhook ? `(${tgStatus.liveWebhook.pendingUpdateCount} pending)` : ''}
                </p>
                <p className="font-mono-num text-white mt-1 truncate">
                  {tgStatus.liveWebhook?.url || 'Not registered on Telegram'}
                </p>
              </div>
            </div>

            {tgStatus.liveWebhook?.lastErrorMessage && (
              <div className="p-3 rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/35 text-[#FCA5A5]">
                <p className="font-semibold">
                  Last Telegram Webhook Error{' '}
                  {tgStatus.liveWebhook.lastErrorDate
                    ? `(${new Date(tgStatus.liveWebhook.lastErrorDate).toLocaleString()})`
                    : ''}
                </p>
                <p className="font-mono-num mt-0.5 break-all">
                  {tgStatus.liveWebhook.lastErrorMessage}
                </p>
              </div>
            )}

            <div className="p-3 rounded-xl bg-[#12101C] border border-white/[0.06] space-y-2">
              <label htmlFor="admin-webhook-base-url" className="block text-[#A5A0B5]">
                Public HTTPS App URL for Webhook Registration
              </label>
              <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                <input
                  id="admin-webhook-base-url"
                  type="url"
                  value={webhookBaseUrl}
                  onChange={(e) => setWebhookBaseUrl(e.target.value)}
                  placeholder="https://your-npost-domain.vercel.app"
                  className="flex-1 min-w-[200px] bg-[#181525] border border-white/10 rounded-xl px-3 py-2 text-white font-mono-num focus:outline-none focus:border-[#B14AFF]"
                />
                <button
                  type="button"
                  onClick={handleRegisterWebhook}
                  disabled={!tgStatus.botConfigured || registeringWebhook || !webhookBaseUrl.trim()}
                  className="px-3.5 py-2 rounded-xl bg-[#251E3D] border border-[#B14AFF]/40 hover:bg-[#2E254B] disabled:opacity-40 text-white font-semibold shrink-0"
                >
                  {registeringWebhook ? 'Registering...' : 'Register Webhook'}
                </button>
              </div>
            </div>

            {tgStatus.commands && tgStatus.commands.length > 0 && (
              <div className="p-3 rounded-xl bg-[#12101C] border border-white/[0.06] space-y-2">
                <p className="text-[#706B80]">
                  Interactive Bot Commands ({tgStatus.commands.length})
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {tgStatus.commands.map((cmd) => (
                    <span
                      key={cmd.command}
                      title={cmd.description}
                      className="px-2 py-1 rounded-md bg-[#181525] border border-white/[0.06] font-mono-num text-[11px] text-[#C89BFF]"
                    >
                      /{cmd.command}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {tgStatus.recentEvents && tgStatus.recentEvents.length > 0 && (
              <div className="p-3 rounded-xl bg-[#12101C] border border-white/[0.06] space-y-1.5">
                <p className="text-[#706B80]">Recent Processed Updates</p>
                <div className="space-y-1 max-h-28 overflow-y-auto">
                  {tgStatus.recentEvents.slice(0, 6).map((ev) => (
                    <div
                      key={ev.updateId}
                      className="flex items-center justify-between text-[11px] font-mono-num text-[#A5A0B5]"
                    >
                      <span>
                        #{ev.updateId} · {ev.eventType}
                      </span>
                      <span>{new Date(ev.processedAt).toLocaleTimeString()}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {dbStats && (
          <div className="npost-card rounded-2xl p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-sm font-semibold text-white">
                  Database & Storage Diagnostics
                </h2>
                <p className="text-[#706B80] mt-0.5">
                  Engine: <span className="text-white font-mono-num">{dbStats.mode}</span> · Active
                  DB: <span className="text-[#B14AFF] font-mono-num">{dbStats.activeDbName}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={loadAll}
                className="px-3 py-1.5 rounded-lg bg-[#181525] border border-white/10 text-[#A5A0B5] hover:text-white"
              >
                Refresh Stats
              </button>
            </div>

            <div className="space-y-3">
              {dbStats.databases.map((dbItem) => (
                <div
                  key={dbItem.name}
                  className="p-3.5 rounded-xl bg-[#12101C] border border-white/[0.08] space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono-num font-semibold text-white">{dbItem.name}</span>
                      {dbItem.isActive && (
                        <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-400/30 text-[10px] font-semibold">
                          ACTIVE DB
                        </span>
                      )}
                    </div>
                    <span className="text-[#A5A0B5] font-mono-num">
                      User/Content records: {dbItem.totalUserRecords.toLocaleString()}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                    {['users', 'posts', 'friend_streaks', 'wallets'].map((key) => (
                      <div
                        key={key}
                        className="px-2.5 py-1.5 rounded-lg bg-[#181525] border border-white/[0.05] flex items-center justify-between"
                      >
                        <span className="text-[#706B80] font-mono-num">{key}</span>
                        <span className="text-white font-mono-num font-semibold">
                          {(dbItem.collections[key] ?? 0).toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            <form
              onSubmit={handleWipeDatabase}
              className="pt-3 border-t border-white/[0.08] space-y-3"
            >
              <div>
                <h3 className="font-display text-xs font-semibold text-rose-300">
                  Wipe All User & Demo Data
                </h3>
                <p className="text-[#706B80] mt-0.5">
                  Clears all users, posts, streaks, wallets, transactions, and logs while keeping
                  system roles and gift/achievement definitions.
                </p>
              </div>
              <div className="grid sm:grid-cols-3 gap-3">
                <NPostSelect
                  ariaLabel="Database wipe scope"
                  value={wipeScope}
                  onChange={(val) => setWipeScope(val as 'all_cluster_dbs' | 'active')}
                  align="left"
                  className="w-full"
                  buttonClassName="w-full"
                  options={[
                    { value: 'all_cluster_dbs', label: 'All NPost DBs on cluster' },
                    { value: 'active', label: `Active DB only (${dbStats.activeDbName})` },
                  ]}
                />
                <input
                  value={wipeConfirm}
                  onChange={(e) => setWipeConfirm(e.target.value)}
                  placeholder="Type WIPE-ALL-DATA to confirm"
                  className="bg-[#12101C] border border-rose-500/30 rounded-xl px-3 py-2 text-white font-mono-num placeholder:text-[#706B80]"
                />
                <button
                  type="submit"
                  disabled={wipeConfirm.trim() !== 'WIPE-ALL-DATA' || wiping}
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white font-semibold transition-colors"
                >
                  {wiping ? 'Wiping Database...' : 'Wipe Database Now'}
                </button>
              </div>
            </form>
          </div>
        )}

        <div className="npost-card rounded-2xl p-5 space-y-3">
          <h2 className="font-display text-sm font-semibold text-white">Platform Parameters</h2>
          {settings
            .filter((s) => s.key !== 'demo_wipe_completed_v2')
            .map((s) => (
              <div key={s.key} className="flex items-center justify-between gap-3 text-xs">
                <span className="font-mono-num text-[#A5A0B5]">{s.key}</span>
                <input
                  defaultValue={s.value}
                  onBlur={(e) => saveSetting(s.key, e.target.value)}
                  className="bg-[#12101C] border border-white/10 rounded-lg px-3 py-1.5 text-white font-mono-num"
                />
              </div>
            ))}
        </div>
      </div>
    </AdminShell>
  );
}
