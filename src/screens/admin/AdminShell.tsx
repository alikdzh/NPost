import type { ReactNode } from 'react';
import {
  Activity,
  ArrowLeft,
  BarChart2,
  Coins,
  FileText,
  Flag,
  Flame,
  Gift,
  KeyRound,
  LayoutDashboard,
  Megaphone,
  Settings,
  ShieldAlert,
  Users,
} from 'lucide-react';
import type { PermissionKey } from '../../shared/types';
import { useNPostStore } from '../../stores/useNPostStore';
import { RoleBadge, UserAvatar } from '../../components/badges/RoleBadge';

interface AdminNavItem {
  path: string;
  label: string;
  Icon: typeof LayoutDashboard;
  permission?: PermissionKey;
}

const ADMIN_NAV_ITEMS: AdminNavItem[] = [
  { path: '/admin/dashboard', label: 'Dashboard', Icon: LayoutDashboard, permission: 'analytics.view' },
  { path: '/admin/users', label: 'Users', Icon: Users, permission: 'users.view' },
  { path: '/admin/posts', label: 'Posts', Icon: FileText, permission: 'posts.moderate' },
  { path: '/admin/reports', label: 'Reports', Icon: Flag, permission: 'reports.manage' },
  { path: '/admin/streaks', label: 'Streaks & Groups', Icon: Flame, permission: 'streaks.manage' },
  { path: '/admin/gifts', label: 'Gifts & Economy', Icon: Gift, permission: 'wallet.view' },
  { path: '/admin/wallet', label: 'Wallet & Coins', Icon: Coins, permission: 'wallet.view' },
  { path: '/admin/announcements', label: 'Announcements', Icon: Megaphone, permission: 'announcements.manage' },
  { path: '/admin/analytics', label: 'Analytics', Icon: BarChart2, permission: 'analytics.view' },
  { path: '/admin/roles', label: 'Roles & Permissions', Icon: KeyRound, permission: 'roles.manage' },
  { path: '/admin/audit-logs', label: 'Audit Logs', Icon: Activity, permission: 'audit_logs.view' },
  { path: '/admin/settings', label: 'System & Telegram', Icon: Settings, permission: 'system.configure' },
];

export function AdminShell({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const { currentUser, permissions, route, navigate } = useNPostStore();

  const canAccess = (perm?: PermissionKey) => {
    if (!currentUser) return false;
    if (currentUser.role === 'DEVELOPER') return true;
    if (!perm) return currentUser.role !== 'USER';
    return permissions.includes(perm);
  };

  if (!currentUser || currentUser.role === 'USER') {
    return (
      <div className="min-h-screen bg-[#09080F] text-white flex items-center justify-center p-6">
        <div className="npost-card rounded-3xl p-8 max-w-sm text-center space-y-4">
          <ShieldAlert className="w-10 h-10 text-rose-400 mx-auto" />
          <h1 className="font-display text-lg font-bold">Administrative Access Required</h1>
          <p className="text-sm text-[#A5A0B5]">
            Your current role does not have permission to open the NPost Admin Console.
          </p>
          <button
            type="button"
            onClick={() => navigate('/home')}
            className="w-full py-3 rounded-xl npost-gradient text-xs font-semibold text-white"
          >
            Return to NPost
          </button>
        </div>
      </div>
    );
  }

  const visibleItems = ADMIN_NAV_ITEMS.filter((item) => canAccess(item.permission));

  return (
    <div className="min-h-screen bg-[#09080F] text-white flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex flex-col w-64 shrink-0 border-r border-white/[0.08] bg-[#0D0B15] p-4 justify-between sticky top-0 h-screen">
        <div className="space-y-5 overflow-y-auto">
          <div className="flex items-center justify-between px-2">
            <span className="font-display text-lg font-bold text-white">
              NPost <span className="text-[#B14AFF]">Admin</span>
            </span>
            <RoleBadge role={currentUser.role} />
          </div>

          <nav aria-label="Admin navigation" className="space-y-1">
            {visibleItems.map(({ path, label, Icon }) => {
              const active = route === path || (path === '/admin/dashboard' && route === '/admin');
              return (
                <button
                  key={path}
                  type="button"
                  onClick={() => navigate(path)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium transition-colors min-h-[40px] ${
                    active
                      ? 'bg-[#211B32] text-white border border-white/10'
                      : 'text-[#A5A0B5] hover:text-white hover:bg-white/[0.04]'
                  }`}
                >
                  <Icon className={`w-4 h-4 ${active ? 'text-[#B14AFF]' : ''}`} />
                  <span className="truncate">{label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="pt-4 border-t border-white/[0.08] space-y-3">
          <div className="flex items-center gap-2.5 px-2">
            <UserAvatar user={currentUser} size="sm" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-white truncate">{currentUser.displayName}</p>
              <p className="text-[11px] text-[#706B80] truncate">@{currentUser.username}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate('/home')}
            className="w-full py-2.5 rounded-xl bg-[#181525] border border-white/10 text-xs font-medium text-white flex items-center justify-center gap-1.5 hover:bg-[#211B32]"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to NPost App</span>
          </button>
        </div>
      </aside>

      {/* Main Admin Workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-14 px-4 lg:px-6 bg-[#09080F]/90 backdrop-blur-md border-b border-white/[0.08] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => navigate('/home')}
              aria-label="Back to NPost App"
              className="lg:hidden min-h-[38px] px-2.5 rounded-lg bg-[#181525] border border-white/10 text-xs text-white flex items-center gap-1"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>App</span>
            </button>
            <div className="text-xs text-[#706B80] hidden sm:block">Admin Console /</div>
            <h1 className="font-display text-sm sm:text-base font-semibold text-white truncate">
              {title}
            </h1>
          </div>
          <RoleBadge role={currentUser.role} size="sm" />
        </header>

        {/* Mobile Admin Horizontal Tab Strip */}
        <div className="lg:hidden flex items-center gap-1.5 px-4 py-2.5 border-b border-white/[0.08] overflow-x-auto bg-[#0D0B15]">
          {visibleItems.map(({ path, label }) => {
            const active = route === path || (path === '/admin/dashboard' && route === '/admin');
            return (
              <button
                key={path}
                type="button"
                onClick={() => navigate(path)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 ${
                  active ? 'bg-[#8B35F5] text-white' : 'bg-[#181525] text-[#A5A0B5]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        <main className="flex-1 p-4 lg:p-6 max-w-6xl w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
