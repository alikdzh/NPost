import { useEffect, useState, type ReactNode } from 'react';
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
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  ShieldAlert,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react';
import type { PermissionKey } from '../../shared/types';
import { useNPostStore } from '../../stores/useNPostStore';
import { RoleBadge, UserAvatar } from '../../components/badges/RoleBadge';

interface AdminNavItem {
  path: string;
  label: string;
  Icon: typeof LayoutDashboard;
  permission?: PermissionKey;
  developerOnly?: boolean;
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
  {
    path: '/admin/developer-config',
    label: 'Developer Config',
    Icon: SlidersHorizontal,
    developerOnly: true,
  },
];

const SIDEBAR_STORAGE_KEY = 'npost_admin_sidebar_collapsed';

export function AdminShell({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const { currentUser, permissions, route, navigate } = useNPostStore();
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(sidebarCollapsed));
    } catch {
      // Ignore storage failures
    }
  }, [sidebarCollapsed]);

  const canAccess = (item: AdminNavItem) => {
    if (!currentUser) return false;
    if (item.developerOnly) return currentUser.role === 'DEVELOPER';
    if (currentUser.role === 'DEVELOPER') return true;
    if (!item.permission) return currentUser.role !== 'USER';
    return permissions.includes(item.permission);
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

  const visibleItems = ADMIN_NAV_ITEMS.filter((item) => canAccess(item));

  return (
    <div className="min-h-dvh bg-[#09080F] text-white flex overflow-x-clip">
      {/* Collapsible Desktop Sidebar */}
      <aside
        aria-label="Admin sidebar"
        className={`hidden lg:flex flex-col shrink-0 border-r border-white/[0.08] bg-[#0D0B15] sticky top-0 h-dvh transition-[width] duration-200 ${
          sidebarCollapsed ? 'w-[76px] p-3' : 'w-64 p-4'
        } justify-between`}
      >
        <div className="flex-1 min-h-0 flex flex-col gap-4">
          <div
            className={`flex items-center ${
              sidebarCollapsed ? 'justify-center' : 'justify-between px-1.5'
            } gap-2 shrink-0`}
          >
            {!sidebarCollapsed && (
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-display text-lg font-bold text-white truncate">
                  NPost <span className="text-[#B14AFF]">Admin</span>
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={() => setSidebarCollapsed((v) => !v)}
              aria-label={sidebarCollapsed ? 'Expand admin sidebar' : 'Collapse admin sidebar'}
              title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className="w-9 h-9 rounded-xl bg-[#181525] border border-white/10 text-[#A5A0B5] hover:text-white hover:border-[#B14AFF]/50 flex items-center justify-center shrink-0 transition-colors"
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
          </div>

          <nav aria-label="Admin navigation" className="flex-1 overflow-y-auto space-y-1 pr-0.5">
            {visibleItems.map(({ path, label, Icon }) => {
              const active = route === path || (path === '/admin/dashboard' && route === '/admin');
              return (
                <button
                  key={path}
                  type="button"
                  onClick={() => navigate(path)}
                  title={label}
                  aria-label={label}
                  className={`w-full flex items-center ${
                    sidebarCollapsed ? 'justify-center px-0' : 'gap-2.5 px-3'
                  } py-2.5 rounded-xl text-xs font-medium transition-colors min-h-[40px] ${
                    active
                      ? 'bg-[#211B32] text-white border border-white/10'
                      : 'text-[#A5A0B5] hover:text-white hover:bg-white/[0.04]'
                  }`}
                >
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#B14AFF]' : ''}`} />
                  {!sidebarCollapsed && <span className="truncate">{label}</span>}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="pt-3 border-t border-white/[0.08] space-y-2.5 shrink-0">
          <div
            className={`flex items-center ${
              sidebarCollapsed ? 'justify-center' : 'gap-2.5 px-1.5'
            }`}
          >
            <UserAvatar user={currentUser} size="sm" />
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <p className="text-xs font-semibold text-white truncate">{currentUser.displayName}</p>
                <p className="text-[11px] text-[#706B80] truncate">@{currentUser.username}</p>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => navigate('/home')}
            title="Back to NPost App"
            aria-label="Back to NPost App"
            className="w-full py-2.5 rounded-xl bg-[#181525] border border-white/10 text-xs font-medium text-white flex items-center justify-center gap-1.5 hover:bg-[#211B32]"
          >
            <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
            {!sidebarCollapsed && <span>Back to NPost App</span>}
          </button>
        </div>
      </aside>

      {/* Collapsible Mobile / Tablet Drawer */}
      {mobileMenuOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Admin navigation menu"
          className="lg:hidden fixed inset-0 z-[60] flex"
        >
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-sm"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[85vw] h-dvh bg-[#0D0B15] border-r border-white/10 p-4 flex flex-col justify-between">
            <div className="flex-1 min-h-0 flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/[0.08]">
                <span className="font-display text-base font-bold text-white">
                  NPost <span className="text-[#B14AFF]">Admin</span>
                </span>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Close admin menu"
                  className="w-9 h-9 rounded-xl bg-[#181525] border border-white/10 flex items-center justify-center text-[#A5A0B5] hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <nav aria-label="Mobile admin navigation" className="flex-1 overflow-y-auto space-y-1">
                {visibleItems.map(({ path, label, Icon }) => {
                  const active = route === path || (path === '/admin/dashboard' && route === '/admin');
                  return (
                    <button
                      key={path}
                      type="button"
                      onClick={() => {
                        setMobileMenuOpen(false);
                        navigate(path);
                      }}
                      className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium min-h-[42px] ${
                        active
                          ? 'bg-[#211B32] text-white border border-white/10'
                          : 'text-[#A5A0B5] hover:text-white hover:bg-white/[0.04]'
                      }`}
                    >
                      <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#B14AFF]' : ''}`} />
                      <span className="truncate">{label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>

            <div className="pt-3 border-t border-white/[0.08] space-y-2.5 shrink-0">
              <div className="flex items-center gap-2.5 px-1">
                <UserAvatar user={currentUser} size="sm" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white truncate">{currentUser.displayName}</p>
                  <p className="text-[11px] text-[#706B80] truncate">@{currentUser.username}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  navigate('/home');
                }}
                className="w-full py-2.5 rounded-xl bg-[#181525] border border-white/10 text-xs font-medium text-white flex items-center justify-center gap-1.5"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to NPost App</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Admin Workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-14 px-3 sm:px-4 lg:px-6 bg-[#09080F]/95 backdrop-blur-md border-b border-white/[0.08] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open admin sidebar menu"
              className="lg:hidden min-h-[38px] min-w-[38px] px-2 rounded-xl bg-[#181525] border border-white/10 text-white flex items-center justify-center shrink-0 hover:border-[#B14AFF]/50"
            >
              <Menu className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setSidebarCollapsed((v) => !v)}
              aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className="hidden lg:flex min-h-[36px] min-w-[36px] rounded-xl bg-[#181525] border border-white/10 text-[#A5A0B5] hover:text-white items-center justify-center shrink-0"
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
            <button
              type="button"
              onClick={() => navigate('/home')}
              aria-label="Back to NPost App"
              className="lg:hidden min-h-[38px] px-2.5 rounded-xl bg-[#181525] border border-white/10 text-xs text-white flex items-center gap-1 shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span className="hidden xs:inline">App</span>
            </button>
            <div className="text-xs text-[#706B80] hidden md:block shrink-0">Admin Console /</div>
            <h1 className="font-display text-sm sm:text-base font-semibold text-white truncate min-w-0">
              {title}
            </h1>
          </div>
          <div className="shrink-0">
            <RoleBadge role={currentUser.role} size="sm" />
          </div>
        </header>

        <main className="flex-1 p-3 sm:p-4 lg:p-6 max-w-6xl w-full mx-auto min-w-0">{children}</main>
      </div>
    </div>
  );
}
