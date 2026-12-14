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

export function AdminDashboardView({ mode = 'dashboard' }: { mode?: 'dashboard' | 'analytics' }) {
  const { navigate } = useNPostStore();
  const [data, setData] = useState<DashboardPayload | null>(null);

  useEffect(() => {
    apiFetch<DashboardPayload>('/api/v1/admin/dashboard').then(setData);
  }, []);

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
