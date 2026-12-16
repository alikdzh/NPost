import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { useNPostStore } from '../../stores/useNPostStore';
import { AdminShell } from './AdminShell';

interface DashboardPayload {
  metrics: {
    totalUsers: number;
    dailyActiveUsers: number;
    totalPosts: number;
    totalComments: number;
    totalLikes: number;
    activeFriendStreaks: number;
    activeCoupleStreaks: number;
    activeGroupStreaks: number;
    totalCoinsInCirculation: number;
    giftTransactions: number;
    premiumSubscribers: number;
    pendingReports: number;
  };
  recentAudits: {
    id: string;
    actorUsername: string;
    actorRole: string;
    action: string;
    targetEntity: string;
    reason: string;
    created_at: string;
  }[];
  activitySeries: { day: string; users: number; posts: number; checkins: number }[];
}

interface LatencySummary {
  count: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
}

interface PerfSnapshot {
  generatedAt: string;
  api: LatencySummary & {
    totalRequests: number;
    totalErrors: number;
    errorRatePercent: number;
    topRoutes: Array<
      LatencySummary & {
        route: string;
        requests: number;
        errors: number;
      }
    >;
  };
  database: LatencySummary & {
    totalQueries: number;
    slowQueries: number;
  };
  cache: {
    backend: 'upstash-redis+l1' | 'memory-lru';
    entries: number;
    maxEntries: number;
    hits: number;
    misses: number;
    hitRatePercent: number;
  };
  memory: {
    rssMb: number;
    heapUsedMb: number;
    heapTotalMb: number;
    externalMb: number;
  };
  webVitals: {
    sampleCount: number;
    lcp: LatencySummary;
    inp: LatencySummary;
    ttfb: LatencySummary;
    loadEvent: LatencySummary;
    avgCls: number;
  };
}

export function AdminDashboardView({ mode = 'dashboard' }: { mode?: 'dashboard' | 'analytics' }) {
  const navigate = useNPostStore((s) => s.navigate);
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [perf, setPerf] = useState<PerfSnapshot | null>(null);

  useEffect(() => {
    apiFetch<DashboardPayload>('/api/v1/admin/dashboard').then(setData);
    if (mode === 'analytics') {
      apiFetch<PerfSnapshot>('/api/v1/admin/performance')
        .then(setPerf)
        .catch(() => setPerf(null));
    }
  }, [mode]);

  if (!data) {
    return (
      <AdminShell title={mode === 'analytics' ? 'Platform Analytics' : 'Dashboard'}>
        <p className="text-sm text-[#A5A0B5]">Loading platform telemetry...</p>
      </AdminShell>
    );
  }

  const m = data.metrics;
  const maxCheckins = Math.max(...data.activitySeries.map((d) => d.checkins), 1);

  return (
    <AdminShell title={mode === 'analytics' ? 'Platform Analytics' : 'Dashboard'}>
      <div className="space-y-6">
        {/* KPI Grid */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {[
            { label: 'Total Users', value: m.totalUsers, sub: `${m.dailyActiveUsers} active` },
            { label: 'Total Posts', value: m.totalPosts, sub: `${m.totalComments} comments` },
            {
              label: 'Active Streaks',
              value: m.activeFriendStreaks + m.activeCoupleStreaks + m.activeGroupStreaks,
              sub: `${m.activeGroupStreaks} groups`,
            },
            {
              label: 'Coins Circulation',
              value: m.totalCoinsInCirculation.toLocaleString(),
              sub: `${m.giftTransactions} gifts sent`,
            },
            { label: 'Premium Subscribers', value: m.premiumSubscribers, sub: 'Active plans' },
            { label: 'Total Likes', value: m.totalLikes, sub: 'Feed engagement' },
            { label: 'Pending Reports', value: m.pendingReports, sub: 'Moderation queue' },
            { label: 'Couple Streaks', value: m.activeCoupleStreaks, sub: `${m.activeFriendStreaks} friend` },
          ].map((kpi) => (
            <div key={kpi.label} className="npost-card rounded-2xl p-4">
              <p className="text-xs text-[#A5A0B5]">{kpi.label}</p>
              <p className="font-display text-2xl font-bold text-white mt-1 tabular-nums">
                {kpi.value}
              </p>
              <p className="text-[11px] text-[#706B80] mt-1">{kpi.sub}</p>
            </div>
          ))}
        </div>

        {/* Performance & Web Vitals Telemetry (Admin Analytics only) */}
        {mode === 'analytics' && perf && (
          <div className="npost-card rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div>
                <h2 className="font-display text-sm font-semibold text-white">
                  Runtime Performance & Web Vitals
                </h2>
                <p className="text-xs text-[#706B80]">
                  API latency percentiles, database query speed, cache hit rate, and client vitals
                </p>
              </div>
              <span className="text-xs font-mono-num text-[#B14AFF]">
                Cache: {perf.cache.backend} ({perf.cache.hitRatePercent}% hit)
              </span>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div className="rounded-xl bg-[#12101C] border border-white/[0.06] p-3">
                <p className="text-[#706B80]">API Latency (p50 / p95 / p99)</p>
                <p className="font-mono-num text-sm font-semibold text-white mt-1">
                  {perf.api.p50Ms} / {perf.api.p95Ms} / {perf.api.p99Ms} ms
                </p>
                <p className="text-[11px] text-[#A5A0B5] mt-1">
                  {perf.api.totalRequests} req · {perf.api.errorRatePercent}% err
                </p>
              </div>
              <div className="rounded-xl bg-[#12101C] border border-white/[0.06] p-3">
                <p className="text-[#706B80]">DB Query Latency (p50 / p95)</p>
                <p className="font-mono-num text-sm font-semibold text-white mt-1">
                  {perf.database.p50Ms} / {perf.database.p95Ms} ms
                </p>
                <p className="text-[11px] text-[#A5A0B5] mt-1">
                  {perf.database.totalQueries} ops · {perf.database.slowQueries} slow
                </p>
              </div>
              <div className="rounded-xl bg-[#12101C] border border-white/[0.06] p-3">
                <p className="text-[#706B80]">Server Memory (RSS / Heap)</p>
                <p className="font-mono-num text-sm font-semibold text-white mt-1">
                  {perf.memory.rssMb} MB / {perf.memory.heapUsedMb} MB
                </p>
                <p className="text-[11px] text-[#A5A0B5] mt-1">
                  L1 cached keys: {perf.cache.entries}/{perf.cache.maxEntries}
                </p>
              </div>
              <div className="rounded-xl bg-[#12101C] border border-white/[0.06] p-3">
                <p className="text-[#706B80]">Web Vitals (LCP / INP / CLS)</p>
                <p className="font-mono-num text-sm font-semibold text-white mt-1">
                  {perf.webVitals.lcp.p50Ms}ms / {perf.webVitals.inp.p50Ms}ms /{' '}
                  {perf.webVitals.avgCls}
                </p>
                <p className="text-[11px] text-[#A5A0B5] mt-1">
                  TTFB {perf.webVitals.ttfb.p50Ms}ms · {perf.webVitals.sampleCount} samples
                </p>
              </div>
            </div>

            {perf.api.topRoutes.length > 0 && (
              <div className="pt-2 border-t border-white/[0.06]">
                <p className="text-[11px] uppercase tracking-wider text-[#706B80] mb-2">
                  Top Observed Endpoints
                </p>
                <div className="space-y-1.5 text-xs">
                  {perf.api.topRoutes.slice(0, 5).map((r) => (
                    <div
                      key={r.route}
                      className="flex items-center justify-between gap-3 text-[#A5A0B5]"
                    >
                      <span className="font-mono-num truncate text-white">{r.route}</span>
                      <span className="font-mono-num shrink-0">
                        p50 {r.p50Ms}ms · p95 {r.p95Ms}ms ({r.requests}x)
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Interactive Weekly Streak & Post Activity Chart */}
        <div className="npost-card rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-display text-sm font-semibold text-white">
                7-Day Streak & Social Activity
              </h2>
              <p className="text-xs text-[#706B80]">Daily check-ins vs published moments</p>
            </div>
            <span className="text-xs font-mono-num text-[#B14AFF]">Live Backend Metrics</span>
          </div>

          <div className="grid grid-cols-7 gap-3 items-end h-40 pt-4">
            {data.activitySeries.map((point) => {
              const barHeight = Math.max(12, Math.round((point.checkins / maxCheckins) * 100));
              return (
                <div key={point.day} className="flex flex-col items-center gap-2 h-full justify-end">
                  <span className="text-[10px] font-mono-num text-[#A5A0B5]">{point.checkins}</span>
                  <div className="w-full max-w-[36px] bg-[#12101C] rounded-t-lg h-full flex items-end overflow-hidden border border-white/[0.06]">
                    <div
                      className="w-full npost-gradient rounded-t-lg transition-all"
                      style={{ height: `${barHeight}%` }}
                    />
                  </div>
                  <span className="text-[11px] text-[#706B80]">{point.day}</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Recent Admin Audit Activity */}
        <div className="npost-card rounded-2xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-white/[0.08] flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-white">
              Recent Administrative Activity
            </h2>
            <button
              type="button"
              onClick={() => navigate('/admin/audit-logs')}
              className="text-xs text-[#B14AFF] hover:underline"
            >
              View full audit log
            </button>
          </div>
          <div className="divide-y divide-white/[0.06]">
            {data.recentAudits.length === 0 ? (
              <p className="px-5 py-6 text-xs text-[#706B80]">No recent administrative actions yet.</p>
            ) : (
              data.recentAudits.map((a) => (
                <div key={a.id} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <p className="text-white font-medium">
                      @{a.actorUsername} ({a.actorRole}) · <span className="text-[#B14AFF]">{a.action}</span>
                    </p>
                    <p className="text-[#706B80] truncate">{a.reason}</p>
                  </div>
                  <span className="text-[#706B80] font-mono-num shrink-0">
                    {new Date(a.created_at).toLocaleDateString()}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </AdminShell>
  );
}
