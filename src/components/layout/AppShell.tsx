import type { ReactNode } from 'react';
import {
  BarChart3,
  Bell,
  ChevronLeft,
  Crown,
  Flame,
  Gift,
  Home,
  Plus,
  Search,
  Settings,
  Shield,
  Sparkles,
  User,
  Wallet,
} from 'lucide-react';
import { useNPostStore } from '../../stores/useNPostStore';
import { RoleBadge, UserAvatar } from '../badges/RoleBadge';
import { NPostSelect } from '../ui/NPostSelect';

interface AppShellProps {
  title?: string;
  showBack?: boolean;
  children: ReactNode;
}

const PRIMARY_TABS = [
  { path: '/home', label: 'Home', Icon: Home },
  { path: '/explore', label: 'Explore', Icon: Search },
  { path: '/streak', label: 'Streak', Icon: Flame },
  { path: '/board', label: 'Board', Icon: BarChart3 },
  { path: '/profile', label: 'Profile', Icon: User },
];

export function AppShell({ title, showBack = false, children }: AppShellProps) {
  const currentUser = useNPostStore((s) => s.currentUser);
  const route = useNPostStore((s) => s.route);
  const navigate = useNPostStore((s) => s.navigate);
  const goBack = useNPostStore((s) => s.goBack);
  const unreadNotifications = useNPostStore((s) => s.unreadNotifications);
  const authMode = useNPostStore((s) => s.authMode);
  const previewAccounts = useNPostStore((s) => s.previewAccounts);
  const switchPreviewAccount = useNPostStore((s) => s.switchPreviewAccount);

  const isStaff = currentUser && currentUser.role !== 'USER';

  const isTabActive = (tabPath: string) => {
    if (tabPath === '/home') return route === '/home' || route === '/' || route.startsWith('/post/');
    if (tabPath === '/streak') return route.startsWith('/streak');
    if (tabPath === '/profile') return route.startsWith('/profile');
    return route.startsWith(tabPath);
  };

  return (
    <div className="min-h-dvh bg-[#09080F] text-white flex justify-center">
      <div className="w-full max-w-7xl flex">
        {/* Desktop Left Navigation Rail */}
        <aside className="hidden lg:flex flex-col w-64 shrink-0 border-r border-white/[0.08] px-4 py-5 sticky top-0 h-dvh overflow-y-auto justify-between gap-4 bg-[#09080F]">
          <div className="space-y-6">
            <div className="flex items-center justify-between px-2">
              <button
                type="button"
                onClick={() => navigate('/home')}
                className="font-display text-2xl font-bold tracking-tight text-white flex items-center gap-1"
              >
                <span>NPost</span>
                <span className="text-[#B14AFF]">.</span>
              </button>
              <Sparkles className="w-4 h-4 text-[#B14AFF]" />
            </div>

            <nav aria-label="Main navigation" className="space-y-1">
              {PRIMARY_TABS.map(({ path, label, Icon }) => {
                const active = isTabActive(path);
                return (
                  <button
                    key={path}
                    type="button"
                    onClick={() => navigate(path)}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors min-h-[44px] ${
                      active
                        ? 'bg-[#211B32] text-white border border-white/10'
                        : 'text-[#A5A0B5] hover:text-white hover:bg-white/[0.04]'
                    }`}
                  >
                    <Icon className={`w-4 h-4 ${active ? 'text-[#B14AFF]' : ''}`} />
                    <span>{label}</span>
                  </button>
                );
              })}

              <div className="pt-3 mt-3 border-t border-white/[0.08] space-y-1">
                <button
                  type="button"
                  onClick={() => navigate('/notifications')}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium min-h-[44px] ${
                    route.startsWith('/notifications')
                      ? 'bg-[#211B32] text-white'
                      : 'text-[#A5A0B5] hover:text-white hover:bg-white/[0.04]'
                  }`}
                >
                  <span className="flex items-center gap-3">
                    <Bell className="w-4 h-4" />
                    <span>Notifications</span>
                  </span>
                  {unreadNotifications > 0 && (
                    <span className="text-xs font-mono-num text-[#B14AFF] font-semibold">
                      {unreadNotifications}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/wallet')}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium min-h-[44px] ${
                    route.startsWith('/wallet')
                      ? 'bg-[#211B32] text-white'
                      : 'text-[#A5A0B5] hover:text-white hover:bg-white/[0.04]'
                  }`}
                >
                  <Wallet className="w-4 h-4" />
                  <span>Wallet</span>
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/shop')}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium min-h-[44px] ${
                    route.startsWith('/shop') || route.startsWith('/send-gift')
                      ? 'bg-[#211B32] text-white'
                      : 'text-[#A5A0B5] hover:text-white hover:bg-white/[0.04]'
                  }`}
                >
                  <Gift className="w-4 h-4" />
                  <span>Shop & Gifts</span>
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/premium')}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium min-h-[44px] ${
                    route.startsWith('/premium')
                      ? 'bg-[#211B32] text-white'
                      : 'text-[#A5A0B5] hover:text-white hover:bg-white/[0.04]'
                  }`}
                >
                  <Crown className="w-4 h-4 text-[#B14AFF]" />
                  <span>NPost Premium</span>
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/settings')}
                  className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium min-h-[44px] ${
                    route.startsWith('/settings')
                      ? 'bg-[#211B32] text-white'
                      : 'text-[#A5A0B5] hover:text-white hover:bg-white/[0.04]'
                  }`}
                >
                  <Settings className="w-4 h-4" />
                  <span>Settings</span>
                </button>

                {isStaff && (
                  <button
                    type="button"
                    onClick={() => navigate('/admin/dashboard')}
                    className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-semibold text-[#D4A6FF] bg-[#8B35F5]/15 border border-[#B14AFF]/30 hover:bg-[#8B35F5]/25 min-h-[44px] mt-2"
                  >
                    <Shield className="w-4 h-4" />
                    <span>Admin Console</span>
                  </button>
                )}
              </div>
            </nav>

            <button
              type="button"
              onClick={() => navigate('/create-post')}
              className="w-full py-3 rounded-xl npost-gradient text-sm font-semibold text-white flex items-center justify-center gap-2 shadow-lg shadow-[#8B35F5]/25 hover:opacity-95 transition-opacity min-h-[44px]"
            >
              <Plus className="w-4 h-4" />
              <span>Create Post</span>
            </button>
          </div>

          {currentUser && (
            <button
              type="button"
              onClick={() => navigate('/profile')}
              className="flex items-center gap-3 p-2.5 rounded-2xl bg-[#12101C] border border-white/[0.08] hover:border-white/20 text-left"
            >
              <UserAvatar user={currentUser} size="sm" />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <p className="text-xs font-semibold text-white truncate">
                    {currentUser.displayName}
                  </p>
                  <RoleBadge role={currentUser.role} />
                </div>
                <p className="text-[11px] text-[#706B80] truncate">@{currentUser.username}</p>
              </div>
            </button>
          )}
        </aside>

        {/* Center App Column */}
        <div className="flex-1 min-w-0 flex flex-col min-h-dvh border-r border-white/[0.08]">
          {/* Sticky Compact Header */}
          <header className="sticky top-0 z-30 h-14 px-4 bg-[#09080F]/90 backdrop-blur-md border-b border-white/[0.08] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              {showBack ? (
                <button
                  type="button"
                  onClick={goBack}
                  aria-label="Go back"
                  className="min-h-[40px] px-2 -ml-2 flex items-center gap-1 text-sm text-[#A5A0B5] hover:text-white rounded-lg"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span>Back</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => navigate('/home')}
                  className="lg:hidden font-display text-xl font-bold tracking-tight text-white"
                >
                  NPost<span className="text-[#B14AFF]">.</span>
                </button>
              )}
              {title && (
                <h1 className="font-display text-base font-semibold text-white truncate">
                  {title}
                </h1>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {isStaff && (
                <button
                  type="button"
                  onClick={() => navigate('/admin/dashboard')}
                  aria-label="Open Admin Console"
                  title="Admin Console"
                  className="lg:hidden min-h-[40px] min-w-[40px] rounded-xl bg-[#8B35F5]/15 border border-[#B14AFF]/30 text-[#D4A6FF] flex items-center justify-center"
                >
                  <Shield className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => navigate('/wallet')}
                aria-label="Open Wallet"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#A5A0B5] hover:text-white hover:bg-white/5"
              >
                <Wallet className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => navigate('/notifications')}
                aria-label="Open Notifications"
                className="relative min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#A5A0B5] hover:text-white hover:bg-white/5"
              >
                <Bell className="w-4 h-4" />
                {unreadNotifications > 0 && (
                  <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-[#B14AFF]" />
                )}
              </button>
              <button
                type="button"
                onClick={() => navigate('/settings')}
                aria-label="Open Settings"
                className="lg:hidden min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[#A5A0B5] hover:text-white hover:bg-white/5"
              >
                <Settings className="w-4 h-4" />
              </button>
            </div>
          </header>

          {/* Main Content */}
          <main className="flex-1 pb-20 lg:pb-8">{children}</main>

          {/* Mobile 5-Tab Bottom Navigation */}
          <nav
            aria-label="Mobile bottom navigation"
            className="lg:hidden fixed bottom-0 left-0 right-0 z-40 h-16 pb-safe bg-[#09080F]/95 backdrop-blur-md border-t border-white/[0.08] grid grid-cols-5 items-center"
          >
            {PRIMARY_TABS.map(({ path, label, Icon }) => {
              const active = isTabActive(path);
              return (
                <button
                  key={path}
                  type="button"
                  onClick={() => navigate(path)}
                  className={`flex flex-col items-center justify-center h-full gap-1 transition-colors ${
                    active ? 'text-[#B14AFF]' : 'text-[#706B80] hover:text-[#A5A0B5]'
                  }`}
                >
                  <Icon className="w-5 h-5" />
                  <span className="text-[10px] font-medium tracking-tight">{label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Desktop Right Context Rail */}
        <aside className="hidden xl:flex flex-col w-80 shrink-0 px-5 py-5 gap-5 sticky top-0 h-dvh overflow-y-auto">
          {currentUser && (
            <div className="npost-card rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#A5A0B5]">Daily Streak</span>
                <button
                  type="button"
                  onClick={() => navigate('/streak')}
                  className="text-xs text-[#B14AFF] hover:underline font-medium"
                >
                  Open connections
                </button>
              </div>
              <div className="flex items-baseline gap-2">
                <span className="font-display text-3xl font-bold text-white tabular-nums">
                  {currentUser.streakStats.currentDays}
                </span>
                <span className="text-xs text-[#A5A0B5]">days active</span>
              </div>
              <div className="grid grid-cols-3 gap-2 pt-2 border-t border-white/[0.06] text-xs">
                <div>
                  <p className="text-[#706B80]">Friend</p>
                  <p className="font-semibold text-white tabular-nums">
                    {currentUser.streakStats.friendDays}d
                  </p>
                </div>
                <div>
                  <p className="text-[#706B80]">Couple</p>
                  <p className="font-semibold text-white tabular-nums">
                    {currentUser.streakStats.coupleDays}d
                  </p>
                </div>
                <div>
                  <p className="text-[#706B80]">Group</p>
                  <p className="font-semibold text-white tabular-nums">
                    {currentUser.streakStats.groupDays}d
                  </p>
                </div>
              </div>
            </div>
          )}

          <div className="npost-card rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[#A5A0B5]">Quick Actions</span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => navigate('/streak/create-group')}
                className="px-3 py-2.5 rounded-xl bg-[#211B32] hover:bg-[#2A2240] text-xs font-medium text-white text-left"
              >
                + Create Group
              </button>
              <button
                type="button"
                onClick={() => navigate('/shop')}
                className="px-3 py-2.5 rounded-xl bg-[#211B32] hover:bg-[#2A2240] text-xs font-medium text-white text-left"
              >
                Send a Gift
              </button>
            </div>
          </div>

          {authMode === 'PREVIEW_SESSION' && previewAccounts.length > 0 && (
            <div className="npost-card rounded-2xl p-4 space-y-2.5">
              <label
                htmlFor="preview-account-select"
                className="block text-xs font-medium text-[#A5A0B5]"
              >
                Preview Account & Role
              </label>
              <NPostSelect
                id="preview-account-select"
                ariaLabel="Preview Account and Role"
                value={currentUser?.username || ''}
                onChange={(val) => switchPreviewAccount(val)}
                className="w-full"
                buttonClassName="w-full"
                align="left"
                options={previewAccounts.map((acc) => ({
                  value: acc.username,
                  label: `${acc.displayName} · ${acc.role}`,
                }))}
              />
              <p className="text-[11px] text-[#706B80] leading-relaxed">
                Test regular user, Support, Moderator, Admin, and Developer permissions in one app.
              </p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
