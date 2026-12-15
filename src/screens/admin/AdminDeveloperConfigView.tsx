import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Coins,
  Flame,
  Lock,
  MessageSquare,
  RotateCcw,
  Save,
  Search,
  Server,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useNPostStore } from '../../stores/useNPostStore';
import { AdminShell } from './AdminShell';

type ConfigCategory = 'ECONOMY' | 'STREAKS' | 'SOCIAL' | 'PLATFORM';

interface ConfigFieldDefinition {
  key: string;
  label: string;
  description: string;
  category: ConfigCategory;
  valueType: 'number' | 'boolean' | 'string';
  defaultValue: number | boolean | string;
  min?: number;
  max?: number;
  unit?: string;
}

interface UpdatedMeta {
  updatedAt: string | null;
  updatedBy: string | null;
  isOverridden: boolean;
}

interface RuntimeEnvSummary {
  nodeEnv: string;
  mongoConfigured: boolean;
  telegramBotConfigured: boolean;
  webhookSecretConfigured: boolean;
  appUrlConfigured: boolean;
  customSessionSecret: boolean;
  previewBypassEnabled: boolean;
  adminAllowlistCount: number;
  developerAllowlistCount: number;
}

interface DeveloperConfigResponse {
  definitions: ConfigFieldDefinition[];
  values: Record<string, number | boolean | string>;
  updatedMeta: Record<string, UpdatedMeta>;
  runtime: RuntimeEnvSummary;
}

const CATEGORY_META: Record<
  ConfigCategory,
  { title: string; subtitle: string; Icon: typeof Coins }
> = {
  ECONOMY: {
    title: 'Economy, Coins & Rewards',
    subtitle: 'Starter coin grant, daily rewards, milestones, gift split, and Stars packs.',
    Icon: Coins,
  },
  STREAKS: {
    title: 'Streaks, Freeze & Reminders',
    subtitle: 'Streak Freeze pricing, inventory limits, auto-protection, and reminder defaults.',
    Icon: Flame,
  },
  SOCIAL: {
    title: 'Community & Posting',
    subtitle: 'Anonymous posting toggle and post character limits.',
    Icon: MessageSquare,
  },
  PLATFORM: {
    title: 'Platform & Access Control',
    subtitle: 'Bot handle, registration gate, and maintenance safeguard.',
    Icon: Server,
  },
};

export function AdminDeveloperConfigView() {
  const { currentUser, navigate, showToast } = useNPostStore();
  const isDeveloper = currentUser?.role === 'DEVELOPER';

  const [definitions, setDefinitions] = useState<ConfigFieldDefinition[]>([]);
  const [savedValues, setSavedValues] = useState<Record<string, number | boolean | string>>({});
  const [draftValues, setDraftValues] = useState<Record<string, number | boolean | string>>({});
  const [updatedMeta, setUpdatedMeta] = useState<Record<string, UpdatedMeta>>({});
  const [runtime, setRuntime] = useState<RuntimeEnvSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | ConfigCategory>('ALL');
  const [auditReason, setAuditReason] = useState('');

  const applyResponse = useCallback((res: DeveloperConfigResponse) => {
    setDefinitions(res.definitions);
    setSavedValues(res.values);
    setDraftValues(res.values);
    setUpdatedMeta(res.updatedMeta);
    setRuntime(res.runtime);
  }, []);

  const loadConfig = useCallback(async () => {
    if (!isDeveloper) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiFetch<DeveloperConfigResponse>('/api/v1/admin/developer/config');
      applyResponse(res);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load developer configuration.');
    } finally {
      setLoading(false);
    }
  }, [applyResponse, isDeveloper]);

  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  const dirtyKeys = useMemo(() => {
    return definitions
      .filter((def) => draftValues[def.key] !== savedValues[def.key])
      .map((def) => def.key);
  }, [definitions, draftValues, savedValues]);

  const filteredDefinitions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return definitions.filter((def) => {
      if (categoryFilter !== 'ALL' && def.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        def.key.toLowerCase().includes(q) ||
        def.label.toLowerCase().includes(q) ||
        def.description.toLowerCase().includes(q)
      );
    });
  }, [categoryFilter, definitions, search]);

  const groupedDefinitions = useMemo(() => {
    const groups: Array<{ category: ConfigCategory; items: ConfigFieldDefinition[] }> = [];
    const order: ConfigCategory[] = ['ECONOMY', 'STREAKS', 'SOCIAL', 'PLATFORM'];
    for (const cat of order) {
      const items = filteredDefinitions.filter((d) => d.category === cat);
      if (items.length > 0) {
        groups.push({ category: cat, items });
      }
    }
    return groups;
  }, [filteredDefinitions]);

  const handleSave = async () => {
    if (dirtyKeys.length === 0 || saving) return;
    setSaving(true);
    try {
      const updates: Record<string, number | boolean | string> = {};
      for (const k of dirtyKeys) {
        updates[k] = draftValues[k];
      }
      const res = await apiFetch<DeveloperConfigResponse>('/api/v1/admin/developer/config', {
        method: 'PUT',
        body: JSON.stringify({
          updates,
          reason: auditReason.trim() || undefined,
        }),
      });
      applyResponse(res);
      setAuditReason('');
      showToast(`Saved ${dirtyKeys.length} configuration change(s).`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save configuration.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleResetAll = async () => {
    if (resetting) return;
    setResetting(true);
    try {
      const res = await apiFetch<DeveloperConfigResponse>('/api/v1/admin/developer/config/reset', {
        method: 'POST',
      });
      applyResponse(res);
      setAuditReason('');
      showToast('All developer configurations reset to defaults.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to reset configuration.', 'error');
    } finally {
      setResetting(false);
    }
  };

  const handleDiscard = () => {
    setDraftValues(savedValues);
    setAuditReason('');
  };

  if (!isDeveloper) {
    return (
      <AdminShell title="Developer Configuration">
        <div className="npost-card rounded-3xl p-8 max-w-md mx-auto text-center space-y-4 mt-8 border border-rose-500/25">
          <div className="w-12 h-12 rounded-2xl bg-rose-500/15 text-rose-400 flex items-center justify-center mx-auto">
            <Lock className="w-6 h-6" />
          </div>
          <h2 className="font-display text-lg font-bold text-white">Developer Role Required</h2>
          <p className="text-xs text-[#A5A0B5] leading-relaxed">
            This configuration console controls core economy balances, starter coins, and live
            platform limits. Only accounts with the <span className="text-white font-semibold">DEVELOPER</span> role may view or modify these settings.
          </p>
          <button
            type="button"
            onClick={() => navigate('/admin/dashboard')}
            className="w-full py-2.5 rounded-xl bg-[#211B32] border border-white/10 text-xs font-semibold text-white hover:border-[#B14AFF]/50"
          >
            Back to Dashboard
          </button>
        </div>
      </AdminShell>
    );
  }

  return (
    <AdminShell title="Developer Configuration">
      <div className="space-y-5">
        {/* Top Banner & Action Bar */}
        <div className="npost-card rounded-2xl p-4 sm:p-5 border border-[#B14AFF]/25 bg-gradient-to-br from-[#1B142C] to-[#13101D] space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#8B35F5]/20 border border-[#B14AFF]/40 text-[#B14AFF] flex items-center justify-center shrink-0">
                <SlidersHorizontal className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="font-display text-base font-bold text-white">
                    Live Platform Configuration
                  </h2>
                  <span className="px-2 py-0.5 rounded-md bg-[#8B35F5]/20 text-[#D49EFF] text-[10px] font-semibold uppercase tracking-wider">
                    Developer Only
                  </span>
                </div>
                <p className="text-xs text-[#A5A0B5] mt-0.5">
                  Configure starter coins, check-in rewards, Streak Freeze pricing & limits, and
                  platform behavior in real time. All updates are recorded in the audit log.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0 flex-wrap">
              <button
                type="button"
                disabled={resetting || saving}
                onClick={handleResetAll}
                className="px-3 py-2 rounded-xl bg-[#181525] border border-white/10 text-xs font-medium text-[#A5A0B5] hover:text-white flex items-center gap-1.5 min-h-[38px]"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{resetting ? 'Resetting...' : 'Reset Defaults'}</span>
              </button>
              {dirtyKeys.length > 0 && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleDiscard}
                  className="px-3 py-2 rounded-xl bg-[#181525] border border-white/10 text-xs font-medium text-white hover:bg-white/5 min-h-[38px]"
                >
                  Discard ({dirtyKeys.length})
                </button>
              )}
              <button
                type="button"
                disabled={dirtyKeys.length === 0 || saving}
                onClick={handleSave}
                className="px-4 py-2 rounded-xl npost-gradient disabled:opacity-40 text-xs font-semibold text-white flex items-center gap-1.5 min-h-[38px]"
              >
                <Save className="w-3.5 h-3.5" />
                <span>
                  {saving
                    ? 'Saving...'
                    : dirtyKeys.length > 0
                      ? `Save ${dirtyKeys.length} Change${dirtyKeys.length > 1 ? 's' : ''}`
                      : 'Saved'}
                </span>
              </button>
            </div>
          </div>

          {dirtyKeys.length > 0 && (
            <div className="pt-3 border-t border-white/[0.08] flex flex-col sm:flex-row sm:items-center gap-2">
              <span className="text-[11px] font-medium text-amber-300 shrink-0">
                Pending changes: {dirtyKeys.join(', ')}
              </span>
              <input
                type="text"
                value={auditReason}
                onChange={(e) => setAuditReason(e.target.value)}
                placeholder="Optional audit note (e.g. Adjusted starter coins event)"
                className="flex-1 bg-[#12101C] border border-white/10 rounded-xl px-3 py-1.5 text-xs text-white placeholder:text-[#706B80] focus:outline-none focus:border-[#B14AFF]"
              />
            </div>
          )}
        </div>

        {/* Filter & Search Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 rounded-xl bg-[#12101C] border border-white/[0.08] overflow-x-auto">
            {(
              [
                ['ALL', 'All'],
                ['ECONOMY', 'Economy'],
                ['STREAKS', 'Streaks & Freeze'],
                ['SOCIAL', 'Social'],
                ['PLATFORM', 'Platform'],
              ] as const
            ).map(([cat, label]) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                  categoryFilter === cat
                    ? 'bg-[#211B32] text-white'
                    : 'text-[#706B80] hover:text-[#A5A0B5]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="relative sm:w-64">
            <Search className="w-3.5 h-3.5 text-[#706B80] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter config key or label..."
              className="w-full bg-[#12101C] border border-white/[0.08] rounded-xl pl-8 pr-3 py-2 text-xs text-white placeholder:text-[#706B80] focus:outline-none focus:border-[#B14AFF]"
            />
          </div>
        </div>

        {loading ? (
          <div className="npost-card rounded-2xl p-6 text-sm text-[#A5A0B5]">
            Loading developer configuration...
          </div>
        ) : loadError ? (
          <div className="npost-card rounded-2xl p-6 border border-rose-500/30 flex items-center gap-3 text-sm text-rose-300">
            <ShieldAlert className="w-5 h-5 shrink-0" />
            <span>{loadError}</span>
          </div>
        ) : (
          <div className="space-y-5">
            {groupedDefinitions.map(({ category, items }) => {
              const meta = CATEGORY_META[category];
              const CategoryIcon = meta.Icon;
              return (
                <section key={category} className="npost-card rounded-2xl overflow-hidden">
                  <div className="px-4 sm:px-5 py-3.5 border-b border-white/[0.08] bg-[#14111F] flex items-center gap-3">
                    <div className="w-8 h-8 rounded-xl bg-[#211B32] text-[#B14AFF] flex items-center justify-center shrink-0">
                      <CategoryIcon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-display text-sm font-semibold text-white">
                        {meta.title}
                      </h3>
                      <p className="text-[11px] text-[#706B80] truncate">{meta.subtitle}</p>
                    </div>
                  </div>

                  <div className="divide-y divide-white/[0.06]">
                    {items.map((def) => {
                      const draft = draftValues[def.key];
                      const saved = savedValues[def.key];
                      const isDirty = draft !== saved;
                      const isOverridden = updatedMeta[def.key]?.isOverridden;

                      return (
                        <div
                          key={def.key}
                          className={`p-4 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
                            isDirty ? 'bg-[#8B35F5]/[0.06]' : ''
                          }`}
                        >
                          <div className="space-y-1 min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <label
                                htmlFor={`cfg-${def.key}`}
                                className="text-sm font-semibold text-white"
                              >
                                {def.label}
                              </label>
                              <code className="px-1.5 py-0.5 rounded bg-[#12101C] border border-white/10 text-[10px] font-mono-num text-[#A5A0B5]">
                                {def.key}
                              </code>
                              {isOverridden && (
                                <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 text-[10px] font-medium">
                                  Custom
                                </span>
                              )}
                              {isDirty && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-medium">
                                  Unsaved
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-[#A5A0B5] leading-relaxed">
                              {def.description}
                            </p>
                            <div className="flex items-center gap-3 text-[11px] text-[#706B80] flex-wrap">
                              <span>
                                Default:{' '}
                                <strong className="text-[#A5A0B5] font-mono-num">
                                  {String(def.defaultValue)}
                                  {def.unit ? ` ${def.unit}` : ''}
                                </strong>
                              </span>
                              {def.valueType === 'number' &&
                                def.min !== undefined &&
                                def.max !== undefined && (
                                  <span>
                                    Range: {def.min.toLocaleString()}–{def.max.toLocaleString()}
                                  </span>
                                )}
                              {updatedMeta[def.key]?.updatedAt && (
                                <span>
                                  Updated:{' '}
                                  {new Date(
                                    updatedMeta[def.key].updatedAt!
                                  ).toLocaleDateString()}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0 sm:w-52 justify-end">
                            {def.valueType === 'boolean' ? (
                              <button
                                id={`cfg-${def.key}`}
                                type="button"
                                role="switch"
                                aria-checked={Boolean(draft)}
                                onClick={() =>
                                  setDraftValues((prev) => ({
                                    ...prev,
                                    [def.key]: !Boolean(prev[def.key]),
                                  }))
                                }
                                className={`px-3.5 py-2 rounded-xl text-xs font-semibold border min-w-[100px] transition-colors ${
                                  Boolean(draft)
                                    ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                                    : 'bg-[#12101C] border-white/10 text-[#A5A0B5]'
                                }`}
                              >
                                {Boolean(draft) ? 'Enabled' : 'Disabled'}
                              </button>
                            ) : def.valueType === 'number' ? (
                              <div className="flex items-center gap-1.5 w-full sm:w-auto">
                                <input
                                  id={`cfg-${def.key}`}
                                  type="number"
                                  min={def.min}
                                  max={def.max}
                                  step={1}
                                  value={draft === undefined ? '' : Number(draft)}
                                  onChange={(e) => {
                                    const raw = e.target.value;
                                    const parsed = raw === '' ? 0 : Math.floor(Number(raw));
                                    setDraftValues((prev) => ({
                                      ...prev,
                                      [def.key]: Number.isFinite(parsed) ? parsed : 0,
                                    }));
                                  }}
                                  className="w-28 bg-[#12101C] border border-white/15 rounded-xl px-3 py-2 text-right font-mono-num text-xs text-white focus:outline-none focus:border-[#B14AFF]"
                                />
                                {def.unit && (
                                  <span className="text-[11px] text-[#706B80] w-12 truncate">
                                    {def.unit}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <input
                                id={`cfg-${def.key}`}
                                type="text"
                                value={String(draft ?? '')}
                                onChange={(e) =>
                                  setDraftValues((prev) => ({
                                    ...prev,
                                    [def.key]: e.target.value,
                                  }))
                                }
                                className="w-full sm:w-44 bg-[#12101C] border border-white/15 rounded-xl px-3 py-2 font-mono-num text-xs text-white focus:outline-none focus:border-[#B14AFF]"
                              />
                            )}

                            {draft !== def.defaultValue && (
                              <button
                                type="button"
                                title={`Reset ${def.key} to default`}
                                aria-label={`Reset ${def.key} to default`}
                                onClick={() =>
                                  setDraftValues((prev) => ({
                                    ...prev,
                                    [def.key]: def.defaultValue,
                                  }))
                                }
                                className="p-2 rounded-lg bg-[#12101C] border border-white/10 text-[#706B80] hover:text-white"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })}

            {/* Read-Only Runtime Readiness Card */}
            {runtime && (
              <section className="npost-card rounded-2xl p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-sm font-semibold text-white">
                      Runtime & Environment Status
                    </h3>
                    <p className="text-[11px] text-[#706B80]">
                      Read-only server environment health checks (secrets are never exposed).
                    </p>
                  </div>
                  <span className="px-2.5 py-1 rounded-lg bg-[#181525] border border-white/10 font-mono-num text-[11px] text-[#A5A0B5]">
                    ENV: {runtime.nodeEnv}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                  {(
                    [
                      ['MongoDB URI', runtime.mongoConfigured],
                      ['Telegram Bot Token', runtime.telegramBotConfigured],
                      ['Webhook Secret', runtime.webhookSecretConfigured],
                      ['Custom Session Secret', runtime.customSessionSecret],
                      ['Public APP_URL', runtime.appUrlConfigured],
                      ['Preview Auth Mode', runtime.previewBypassEnabled],
                    ] as const
                  ).map(([label, ok]) => (
                    <div
                      key={label}
                      className="rounded-xl bg-[#12101C] border border-white/[0.06] px-3 py-2.5 flex items-center justify-between gap-2"
                    >
                      <span className="text-[#A5A0B5] truncate">{label}</span>
                      <span
                        className={`font-semibold shrink-0 ${
                          ok ? 'text-emerald-400' : 'text-[#706B80]'
                        }`}
                      >
                        {ok ? 'ON' : 'OFF'}
                      </span>
                    </div>
                  ))}
                </div>

                <div className="flex items-center gap-4 text-[11px] text-[#706B80] pt-1">
                  <span>
                    Admin ID Allowlist:{' '}
                    <strong className="text-white font-mono-num">
                      {runtime.adminAllowlistCount}
                    </strong>
                  </span>
                  <span>
                    Developer ID Allowlist:{' '}
                    <strong className="text-white font-mono-num">
                      {runtime.developerAllowlistCount}
                    </strong>
                  </span>
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </AdminShell>
  );
}
