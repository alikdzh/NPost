import { useCallback, useEffect, useState } from 'react';
import { BellRing, Check, Flame, Heart, Infinity as InfinityIcon, LogOut, ShieldCheck, Snowflake } from 'lucide-react';
import type { CoupleStreakDTO, FriendStreakDTO, GroupStreakDTO } from '../shared/types';
import { apiFetch } from '../lib/api';
import { useNPostStore } from '../stores/useNPostStore';
import { AppShell } from '../components/layout/AppShell';
import { RoleBadge, UserAvatar } from '../components/badges/RoleBadge';

export function FriendStreakDetailScreen({ streakId }: { streakId: string }) {
  const { currentUser, openModal, refreshUser, showToast, navigate } = useNPostStore();
  const [streak, setStreak] = useState<FriendStreakDTO | null>(null);
  const [checking, setChecking] = useState(false);
  const [freezing, setFreezing] = useState(false);

  const load = useCallback(async () => {
    const res = await apiFetch<{ streak: FriendStreakDTO }>(`/api/v1/streaks/friends/${streakId}`);
    setStreak(res.streak);
  }, [streakId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCheckIn = async () => {
    if (!streak || streak.myCheckedInToday || checking) return;
    setChecking(true);
    try {
      const res = await apiFetch<{
        newDays: number;
        nextMilestone?: number;
        coinsAwarded: number;
        protectedByFreeze?: boolean;
        freezesUsed?: number;
      }>(`/api/v1/streaks/${streak.kind.toLowerCase()}/${streak.id}/check-in`, { method: 'POST' });
      await load();
      await refreshUser();
      if (res.protectedByFreeze && (res.freezesUsed ?? 0) > 0) {
        showToast(
          `Streak Freeze auto-protected your streak (${res.freezesUsed} used)!`,
          'success'
        );
      }
      openModal({
        kind: 'CHECKIN_SUCCESS',
        days: res.newDays,
        nextMilestone: res.nextMilestone ?? streak.nextMilestone,
        coins: res.coinsAwarded,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Check-in failed.', 'error');
    } finally {
      setChecking(false);
    }
  };

  const handleUseFreeze = async () => {
    if (!streak || freezing) return;
    if ((currentUser?.streakFreezeCount ?? 0) <= 0) {
      navigate('/shop');
      return;
    }
    setFreezing(true);
    try {
      const res = await apiFetch<{ freezesUsed: number; remainingFreezes: number }>(
        `/api/v1/streaks/friend/${streak.id}/freeze`,
        { method: 'POST' }
      );
      await load();
      await refreshUser();
      showToast(
        `Protected with Streak Freeze (${res.remainingFreezes} left).`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to apply Streak Freeze.', 'error');
    } finally {
      setFreezing(false);
    }
  };

  return (
    <AppShell title="Friend Streak" showBack>
      {!streak || !currentUser ? (
        <div className="p-6 text-sm text-[#A5A0B5]">Loading friend streak...</div>
      ) : (
        <div className="p-4 space-y-5 max-w-lg mx-auto">
          <p className="text-center text-[11px] font-semibold tracking-widest uppercase text-[#B14AFF]">
            Friend Streak
          </p>

          {/* Dual Avatars */}
          <div className="flex flex-col items-center text-center space-y-3">
            <div className="flex items-center gap-4">
              <div className="flex flex-col items-center gap-1.5">
                <UserAvatar user={currentUser} size="lg" />
                <span className="text-[10px] font-semibold tracking-wider uppercase text-[#B14AFF]">
                  {streak.myCheckedInToday ? 'CHECKED' : 'WAITING'}
                </span>
              </div>
              <InfinityIcon className="w-5 h-5 text-[#B14AFF]" />
              <div className="flex flex-col items-center gap-1.5">
                <UserAvatar user={streak.partner} size="lg" />
                <span className="text-[10px] font-semibold tracking-wider uppercase text-[#A5A0B5]">
                  {streak.partnerCheckedInToday ? 'CHECKED' : 'WAITING'}
                </span>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-center gap-1.5">
                <p className="text-sm font-medium text-[#A5A0B5]">
                  You × {streak.partner.displayName.split(' ')[0]}
                </p>
                <RoleBadge role={streak.partner.role} />
              </div>
              <p className="font-display text-5xl font-bold text-white mt-1 tabular-nums">
                {streak.currentDays}
              </p>
              <p className="text-xs tracking-widest uppercase text-[#706B80]">Days</p>
              <p className="text-xs text-[#A5A0B5] mt-2">Both showing up, every single day.</p>
            </div>
          </div>

          {/* Shared Daily Progress */}
          <div className="npost-card rounded-2xl p-4 flex items-center justify-between gap-3">
            <div>
              <p className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
                Shared Daily Progress
              </p>
              <p className="text-sm font-semibold text-white mt-1 tabular-nums">
                {streak.checkedCountToday} / 2 checked in today
              </p>
              <p className="text-xs text-[#A5A0B5] mt-0.5">You’re keeping the streak alive.</p>
            </div>
            <button
              type="button"
              disabled={streak.myCheckedInToday || checking}
              onClick={handleCheckIn}
              className={`px-4 py-2.5 rounded-xl text-xs font-semibold min-h-[42px] shrink-0 ${
                streak.myCheckedInToday
                  ? 'bg-[#211B32] text-[#B14AFF] border border-[#B14AFF]/30'
                  : 'npost-gradient text-white'
              }`}
            >
              {streak.myCheckedInToday ? 'CHECKED' : checking ? '...' : 'CHECK-IN'}
            </button>
          </div>

          {/* Streak Freeze Shield */}
          <div className="npost-card rounded-2xl p-4 flex items-center justify-between gap-3 border border-sky-400/20">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-sky-500/15 text-sky-300 flex items-center justify-center shrink-0">
                <Snowflake className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white">
                  {streak.freezeProtectedToday ? 'Streak Frozen Today' : 'Streak Freeze Shield'}
                </p>
                <p className="text-[11px] text-[#A5A0B5]">
                  {streak.freezeProtectedToday
                    ? 'Protected from breaking today.'
                    : `${currentUser.streakFreezeCount ?? 0} available in inventory`}
                </p>
              </div>
            </div>
            {streak.freezeProtectedToday ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500/15 text-sky-300 text-[11px] font-semibold shrink-0">
                <ShieldCheck className="w-3.5 h-3.5" />
                Protected
              </span>
            ) : !streak.myCheckedInToday ? (
              <button
                type="button"
                disabled={freezing}
                onClick={handleUseFreeze}
                className="px-3 py-2 rounded-xl bg-sky-500/15 border border-sky-400/30 text-sky-300 text-xs font-semibold hover:bg-sky-500/25 shrink-0"
              >
                {(currentUser.streakFreezeCount ?? 0) > 0
                  ? freezing
                    ? 'Freezing...'
                    : 'Use Freeze'
                  : 'Get Freeze'}
              </button>
            ) : null}
          </div>

          {/* Shared Activity Calendar Grid */}
          <div className="npost-card rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
              <span>Shared Activity</span>
              <span>December · Both Checked In</span>
            </div>
            <div className="grid grid-cols-7 gap-2">
              {streak.monthHistory.map((active, idx) => (
                <div
                  key={idx}
                  className={`h-9 rounded-xl flex items-center justify-center border ${
                    active
                      ? 'bg-[#8B35F5]/20 border-[#B14AFF]/40 text-[#B14AFF]'
                      : 'bg-[#12101C] border-white/[0.06] text-[#706B80]'
                  }`}
                >
                  <Flame className="w-4 h-4" />
                </div>
              ))}
            </div>
          </div>

          {/* Next Milestone */}
          <div className="npost-card rounded-2xl p-4 space-y-2.5">
            <p className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
              Next Milestone
            </p>
            <p className="text-sm font-semibold text-white tabular-nums">
              {streak.nextMilestone} days · {streak.daysToMilestone} days to go
            </p>
            <div className="h-2 rounded-full bg-[#12101C] overflow-hidden">
              <div
                className="h-full npost-gradient rounded-full"
                style={{
                  width: `${Math.min(100, Math.round((streak.currentDays / streak.nextMilestone) * 100))}%`,
                }}
              />
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}

export function CoupleStreakDetailScreen({ streakId }: { streakId: string }) {
  const { currentUser, openModal, refreshUser, showToast, navigate } = useNPostStore();
  const [streak, setStreak] = useState<CoupleStreakDTO | null>(null);
  const [checking, setChecking] = useState(false);
  const [freezing, setFreezing] = useState(false);

  const load = useCallback(async () => {
    const res = await apiFetch<{ streak: CoupleStreakDTO }>(`/api/v1/streaks/couples/${streakId}`);
    setStreak(res.streak);
  }, [streakId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCheckIn = async () => {
    if (!streak || streak.myCheckedInToday || checking) return;
    setChecking(true);
    try {
      const res = await apiFetch<{
        newDays: number;
        nextMilestone?: number;
        coinsAwarded: number;
        protectedByFreeze?: boolean;
        freezesUsed?: number;
      }>(`/api/v1/streaks/couple/${streak.id}/check-in`, { method: 'POST' });
      await load();
      await refreshUser();
      if (res.protectedByFreeze && (res.freezesUsed ?? 0) > 0) {
        showToast(
          `Streak Freeze auto-protected your couple streak (${res.freezesUsed} used)!`,
          'success'
        );
      }
      openModal({
        kind: 'CHECKIN_SUCCESS',
        days: res.newDays,
        nextMilestone: res.nextMilestone ?? streak.nextMilestone,
        coins: res.coinsAwarded,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Check-in failed.', 'error');
    } finally {
      setChecking(false);
    }
  };

  const handleUseFreeze = async () => {
    if (!streak || freezing) return;
    if ((currentUser?.streakFreezeCount ?? 0) <= 0) {
      navigate('/shop');
      return;
    }
    setFreezing(true);
    try {
      const res = await apiFetch<{ freezesUsed: number; remainingFreezes: number }>(
        `/api/v1/streaks/couple/${streak.id}/freeze`,
        { method: 'POST' }
      );
      await load();
      await refreshUser();
      showToast(
        `Protected couple streak with Streak Freeze (${res.remainingFreezes} left).`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to apply Streak Freeze.', 'error');
    } finally {
      setFreezing(false);
    }
  };

  return (
    <AppShell title="Couple streak" showBack>
      {!streak || !currentUser ? (
        <div className="p-6 text-sm text-[#A5A0B5]">Loading couple streak...</div>
      ) : (
        <div className="p-4 space-y-5 max-w-lg mx-auto">
          <div className="flex flex-col items-center text-center space-y-3 pt-2">
            <div className="flex items-center gap-4">
              <div className="flex flex-col items-center gap-1.5">
                <UserAvatar user={currentUser} size="lg" />
                <span className="text-[10px] font-semibold tracking-wider uppercase text-[#A5A0B5]">
                  {streak.myCheckedInToday ? 'CHECKED' : 'WAITING'}
                </span>
              </div>
              <Heart className="w-5 h-5 text-[#B14AFF] fill-[#B14AFF]/30" />
              <div className="flex flex-col items-center gap-1.5">
                <UserAvatar user={streak.partner} size="lg" />
                <span className="text-[10px] font-semibold tracking-wider uppercase text-[#B14AFF]">
                  {streak.partnerCheckedInToday ? 'CHECKED' : 'WAITING'}
                </span>
              </div>
            </div>

            <div>
              <p className="text-xs font-semibold tracking-wider uppercase text-[#A5A0B5]">
                YOU × {streak.partner.displayName.split(' ')[0].toUpperCase()}
              </p>
              <p className="font-display text-5xl font-bold text-white mt-1 tabular-nums">
                {streak.currentDays}
              </p>
              <p className="text-xs tracking-widest uppercase text-[#706B80]">Days</p>
              <p className="text-xs text-[#A5A0B5] mt-2">Both showing up, every single day.</p>
            </div>
          </div>

          <div className="npost-card rounded-2xl p-4 flex items-center justify-between gap-3">
            <div>
              <p className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
                Today’s Connection
              </p>
              <p className="text-sm font-semibold text-white mt-1 tabular-nums">
                {streak.checkedCountToday} / 2 Checked
              </p>
              <p className="text-xs text-[#A5A0B5]">
                Next milestone · {streak.nextMilestone} days
              </p>
            </div>
            <button
              type="button"
              disabled={streak.myCheckedInToday || checking}
              onClick={handleCheckIn}
              className={`px-5 py-2.5 rounded-xl text-xs font-semibold min-h-[44px] shrink-0 ${
                streak.myCheckedInToday
                  ? 'bg-[#211B32] text-[#B14AFF] border border-[#B14AFF]/30'
                  : 'npost-gradient text-white shadow-lg shadow-[#8B35F5]/25'
              }`}
            >
              {streak.myCheckedInToday ? 'CHECKED' : checking ? '...' : 'CHECK-IN'}
            </button>
          </div>

          <div className="npost-card rounded-2xl p-4 flex items-center justify-between gap-3 border border-sky-400/20">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-sky-500/15 text-sky-300 flex items-center justify-center shrink-0">
                <Snowflake className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white">
                  {streak.freezeProtectedToday ? 'Streak Frozen Today' : 'Streak Freeze Shield'}
                </p>
                <p className="text-[11px] text-[#A5A0B5]">
                  {streak.freezeProtectedToday
                    ? 'Protected from breaking today.'
                    : `${currentUser.streakFreezeCount ?? 0} available in inventory`}
                </p>
              </div>
            </div>
            {streak.freezeProtectedToday ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500/15 text-sky-300 text-[11px] font-semibold shrink-0">
                <ShieldCheck className="w-3.5 h-3.5" />
                Protected
              </span>
            ) : !streak.myCheckedInToday ? (
              <button
                type="button"
                disabled={freezing}
                onClick={handleUseFreeze}
                className="px-3 py-2 rounded-xl bg-sky-500/15 border border-sky-400/30 text-sky-300 text-xs font-semibold hover:bg-sky-500/25 shrink-0"
              >
                {(currentUser.streakFreezeCount ?? 0) > 0
                  ? freezing
                    ? 'Freezing...'
                    : 'Use Freeze'
                  : 'Get Freeze'}
              </button>
            ) : null}
          </div>

          {/* Milestone Path */}
          <div className="npost-card rounded-2xl p-4 space-y-3">
            <p className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
              Milestone Path
            </p>
            <div className="grid grid-cols-4 gap-2 text-center">
              {streak.milestones.map((m) => (
                <div
                  key={m.target}
                  className={`rounded-xl p-2.5 border ${
                    m.state === 'UNLOCKED'
                      ? 'bg-[#8B35F5]/20 border-[#B14AFF]/40'
                      : m.state === 'IN_PROGRESS'
                        ? 'bg-[#211B32] border-white/15'
                        : 'bg-[#12101C] border-white/[0.05] opacity-60'
                  }`}
                >
                  <p className="font-display text-sm font-bold text-white tabular-nums">
                    {m.target}
                  </p>
                  <p className="text-[10px] text-[#A5A0B5] mt-0.5">
                    {m.state === 'UNLOCKED'
                      ? 'Unlocked'
                      : m.state === 'IN_PROGRESS'
                        ? 'In progress'
                        : 'Next up'}
                  </p>
                </div>
              ))}
            </div>
          </div>

          <div className="npost-card rounded-2xl p-4 flex items-center justify-between text-xs">
            <span className="text-[#706B80] uppercase font-semibold">Recent Activity</span>
            <span className="text-[#A5A0B5]">{streak.recentActivity}</span>
          </div>
        </div>
      )}
    </AppShell>
  );
}

export function GroupStreakDetailScreen({ groupId }: { groupId: string }) {
  const { currentUser, openModal, refreshUser, showToast, navigate } = useNPostStore();
  const [group, setGroup] = useState<GroupStreakDTO | null>(null);
  const [busy, setBusy] = useState(false);
  const [freezing, setFreezing] = useState(false);

  const load = useCallback(async () => {
    const res = await apiFetch<{ group: GroupStreakDTO }>(`/api/v1/streaks/groups/${groupId}`);
    setGroup(res.group);
  }, [groupId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleCheckIn = async () => {
    if (!group || group.myCheckedInToday || busy) return;
    setBusy(true);
    try {
      const res = await apiFetch<{
        newDays: number;
        coinsAwarded: number;
        protectedByFreeze?: boolean;
        freezesUsed?: number;
      }>(`/api/v1/streaks/group/${group.id}/check-in`, { method: 'POST' });
      await load();
      await refreshUser();
      if (res.protectedByFreeze && (res.freezesUsed ?? 0) > 0) {
        showToast(
          `Streak Freeze auto-protected your group streak (${res.freezesUsed} used)!`,
          'success'
        );
      }
      openModal({
        kind: 'CHECKIN_SUCCESS',
        days: res.newDays,
        nextMilestone: Math.max(30, res.newDays + 4),
        coins: res.coinsAwarded,
      });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Check-in failed.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleUseFreeze = async () => {
    if (!group || freezing) return;
    if ((currentUser?.streakFreezeCount ?? 0) <= 0) {
      navigate('/shop');
      return;
    }
    setFreezing(true);
    try {
      const res = await apiFetch<{ freezesUsed: number; remainingFreezes: number }>(
        `/api/v1/streaks/group/${group.id}/freeze`,
        { method: 'POST' }
      );
      await load();
      await refreshUser();
      showToast(
        `Protected group streak with Streak Freeze (${res.remainingFreezes} left).`,
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to apply Streak Freeze.', 'error');
    } finally {
      setFreezing(false);
    }
  };

  const handleNotifyMembers = async () => {
    if (!group) return;
    try {
      const res = await apiFetch<{ notifiedCount: number }>(
        `/api/v1/streaks/groups/${group.id}/notify`,
        { method: 'POST' }
      );
      showToast(
        res.notifiedCount > 0
          ? `Sent reminder to ${res.notifiedCount} waiting member(s).`
          : 'Everyone has already checked in today!',
        'success'
      );
    } catch {
      showToast('Failed to send group reminder.', 'error');
    }
  };

  const handleLeave = () => {
    if (!group) return;
    openModal({
      kind: 'CONFIRM_LEAVE_GROUP',
      groupId: group.id,
      groupName: group.name,
      onConfirm: async () => {
        await apiFetch(`/api/v1/streaks/groups/${group.id}/leave`, { method: 'POST' });
        openModal({ kind: 'LEFT_GROUP', groupName: group.name });
      },
    });
  };

  return (
    <AppShell title="Group Streak" showBack>
      {!group ? (
        <div className="p-6 text-sm text-[#A5A0B5]">Loading group streak...</div>
      ) : (
        <div className="p-4 space-y-5 max-w-lg mx-auto">
          <div className="text-center space-y-1">
            <p className="text-[11px] font-semibold tracking-widest uppercase text-[#B14AFF]">
              Group Streak
            </p>
            <h2 className="font-display text-2xl font-bold text-white">{group.name}</h2>
            <p className="text-xs text-[#A5A0B5]">{group.description}</p>
            {group.telegramGroupLinked && (
              <p className="text-[11px] text-sky-400">
                Linked to Telegram: {group.telegramChatTitle || 'Active Group'}
              </p>
            )}
          </div>

          <div className="npost-card rounded-2xl p-4 flex items-center justify-between gap-4">
            <div className="text-center pr-4 border-r border-white/[0.08]">
              <p className="font-display text-3xl font-bold text-white tabular-nums">
                {group.currentDays}
              </p>
              <p className="text-[10px] tracking-wider uppercase text-[#706B80]">Day Streak</p>
            </div>
            <div className="flex-1">
              <p className="text-sm font-semibold text-white tabular-nums">
                {group.checkedInTodayCount} / {group.totalMembers} members checked in
              </p>
              <p className="text-xs text-[#A5A0B5] mt-0.5">
                Min {group.minMembersPerDay} per day keeps the streak alive.
              </p>
            </div>
            {!group.myCheckedInToday && (
              <button
                type="button"
                disabled={busy}
                onClick={handleCheckIn}
                className="px-4 py-2.5 rounded-xl npost-gradient text-xs font-semibold text-white min-h-[42px] shrink-0"
              >
                Check-in
              </button>
            )}
          </div>

          <div className="npost-card rounded-2xl p-4 flex items-center justify-between gap-3 border border-sky-400/20">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-sky-500/15 text-sky-300 flex items-center justify-center shrink-0">
                <Snowflake className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white">
                  {group.freezeProtectedToday ? 'Streak Frozen Today' : 'Streak Freeze Shield'}
                </p>
                <p className="text-[11px] text-[#A5A0B5]">
                  {group.freezeProtectedToday
                    ? 'Protected from breaking today.'
                    : `${currentUser?.streakFreezeCount ?? 0} available in inventory`}
                </p>
              </div>
            </div>
            {group.freezeProtectedToday ? (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-500/15 text-sky-300 text-[11px] font-semibold shrink-0">
                <ShieldCheck className="w-3.5 h-3.5" />
                Protected
              </span>
            ) : !group.myCheckedInToday ? (
              <button
                type="button"
                disabled={freezing}
                onClick={handleUseFreeze}
                className="px-3 py-2 rounded-xl bg-sky-500/15 border border-sky-400/30 text-sky-300 text-xs font-semibold hover:bg-sky-500/25 shrink-0"
              >
                {(currentUser?.streakFreezeCount ?? 0) > 0
                  ? freezing
                    ? 'Freezing...'
                    : 'Use Freeze'
                  : 'Get Freeze'}
              </button>
            ) : null}
          </div>

          <div className="space-y-2.5">
            <h3 className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
              Today’s Participation
            </h3>
            <div className="npost-card rounded-2xl divide-y divide-white/[0.06]">
              {group.members.map((m) => (
                <div key={m.user.id} className="px-4 py-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <UserAvatar user={m.user} size="sm" />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm font-semibold text-white truncate">
                          {m.user.displayName.split(' ')[0]}
                        </span>
                        <RoleBadge role={m.user.role} />
                      </div>
                      <p className="text-xs text-[#A5A0B5]">
                        {m.checkedInToday ? 'Checked in' : 'Waiting'}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 text-xs tabular-nums">
                    {m.checkedInToday ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span className="text-[#A5A0B5]">
                          {m.checkedInAt
                            ? new Date(m.checkedInAt).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })
                            : 'Today'}
                        </span>
                      </>
                    ) : (
                      <span className="text-[#706B80]">Not yet</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
                Group Actions
              </span>
              <button
                type="button"
                onClick={handleLeave}
                className="text-xs text-rose-400 hover:underline flex items-center gap-1"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Leave group</span>
              </button>
            </div>
            <button
              type="button"
              onClick={handleNotifyMembers}
              className="w-full py-3.5 rounded-xl npost-gradient text-xs font-semibold tracking-wider uppercase text-white flex items-center justify-center gap-2 min-h-[46px]"
            >
              <BellRing className="w-4 h-4" />
              <span>Notify Member</span>
            </button>
          </div>
        </div>
      )}
    </AppShell>
  );
}
