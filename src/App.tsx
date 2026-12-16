import { lazy, Suspense, useEffect } from 'react';
import { apiFetch, getAuthToken } from './lib/api';
import { startClientPerfMonitor } from './lib/perfMonitor';
import { showLocalPushNotification } from './lib/pushNotifications';
import { useNPostStore } from './stores/useNPostStore';
import { ConfirmationSheets } from './components/modals/ConfirmationSheets';

// Route-level code splitting: load non-active screens and admin console on demand
const HomeScreen = lazy(() => import('./screens/HomeScreen').then((m) => ({ default: m.HomeScreen })));
const ExploreScreen = lazy(() =>
  import('./screens/ExploreScreen').then((m) => ({ default: m.ExploreScreen }))
);
const CreatePostScreen = lazy(() =>
  import('./screens/CreatePostScreen').then((m) => ({ default: m.CreatePostScreen }))
);
const PostDetailScreen = lazy(() =>
  import('./screens/PostDetailScreen').then((m) => ({ default: m.PostDetailScreen }))
);
const ConnectionsScreen = lazy(() =>
  import('./screens/ConnectionsScreen').then((m) => ({ default: m.ConnectionsScreen }))
);
const CreateGroupScreen = lazy(() =>
  import('./screens/CreateGroupScreen').then((m) => ({ default: m.CreateGroupScreen }))
);
const FriendStreakDetailScreen = lazy(() =>
  import('./screens/StreakDetailScreens').then((m) => ({ default: m.FriendStreakDetailScreen }))
);
const CoupleStreakDetailScreen = lazy(() =>
  import('./screens/StreakDetailScreens').then((m) => ({ default: m.CoupleStreakDetailScreen }))
);
const GroupStreakDetailScreen = lazy(() =>
  import('./screens/StreakDetailScreens').then((m) => ({ default: m.GroupStreakDetailScreen }))
);
const LeaderboardScreen = lazy(() =>
  import('./screens/LeaderboardScreen').then((m) => ({ default: m.LeaderboardScreen }))
);
const ProfileScreen = lazy(() =>
  import('./screens/ProfileScreen').then((m) => ({ default: m.ProfileScreen }))
);
const NotificationsScreen = lazy(() =>
  import('./screens/NotificationsScreen').then((m) => ({ default: m.NotificationsScreen }))
);
const WalletScreen = lazy(() =>
  import('./screens/WalletScreen').then((m) => ({ default: m.WalletScreen }))
);
const ShopScreen = lazy(() =>
  import('./screens/ShopAndGiftScreens').then((m) => ({ default: m.ShopScreen }))
);
const SendGiftScreen = lazy(() =>
  import('./screens/ShopAndGiftScreens').then((m) => ({ default: m.SendGiftScreen }))
);
const PremiumScreen = lazy(() =>
  import('./screens/PremiumScreen').then((m) => ({ default: m.PremiumScreen }))
);
const SettingsScreen = lazy(() =>
  import('./screens/SettingsScreen').then((m) => ({ default: m.SettingsScreen }))
);

// Admin & Developer views — never included in regular user initial bundle
const AdminDashboardView = lazy(() =>
  import('./screens/admin/AdminDashboardViews').then((m) => ({ default: m.AdminDashboardView }))
);
const AdminUsersView = lazy(() =>
  import('./screens/admin/AdminOperationsViews').then((m) => ({ default: m.AdminUsersView }))
);
const AdminModerationView = lazy(() =>
  import('./screens/admin/AdminOperationsViews').then((m) => ({ default: m.AdminModerationView }))
);
const AdminStreaksView = lazy(() =>
  import('./screens/admin/AdminOperationsViews').then((m) => ({ default: m.AdminStreaksView }))
);
const AdminEconomyView = lazy(() =>
  import('./screens/admin/AdminGovernanceViews').then((m) => ({ default: m.AdminEconomyView }))
);
const AdminAnnouncementsView = lazy(() =>
  import('./screens/admin/AdminGovernanceViews').then((m) => ({
    default: m.AdminAnnouncementsView,
  }))
);
const AdminRolesView = lazy(() =>
  import('./screens/admin/AdminGovernanceViews').then((m) => ({ default: m.AdminRolesView }))
);
const AdminAuditLogsView = lazy(() =>
  import('./screens/admin/AdminGovernanceViews').then((m) => ({ default: m.AdminAuditLogsView }))
);
const AdminSystemSettingsView = lazy(() =>
  import('./screens/admin/AdminGovernanceViews').then((m) => ({
    default: m.AdminSystemSettingsView,
  }))
);
const AdminDeveloperConfigView = lazy(() =>
  import('./screens/admin/AdminDeveloperConfigView').then((m) => ({
    default: m.AdminDeveloperConfigView,
  }))
);

function RouteLoadingFallback() {
  return (
    <div className="min-h-dvh bg-[#09080F] text-white flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-md space-y-3">
        <div className="h-10 rounded-xl bg-[#181525] animate-pulse" />
        <div className="h-28 rounded-2xl bg-[#181525] animate-pulse" />
        <div className="h-28 rounded-2xl bg-[#181525] animate-pulse" />
      </div>
    </div>
  );
}

export default function App() {
  const bootAuth = useNPostStore((s) => s.bootAuth);
  const currentUserId = useNPostStore((s) => s.currentUser?.id ?? null);
  const isBooting = useNPostStore((s) => s.isBooting);
  const authError = useNPostStore((s) => s.authError);
  const previewDisabled = useNPostStore((s) => s.previewDisabled);
  const botUsername = useNPostStore((s) => s.botUsername);
  const route = useNPostStore((s) => s.route);
  const navigate = useNPostStore((s) => s.navigate);
  const setUnreadNotifications = useNPostStore((s) => s.setUnreadNotifications);

  useEffect(() => {
    startClientPerfMonitor();
    // Preload HomeScreen chunk in parallel while Telegram auth completes
    void import('./screens/HomeScreen');
    bootAuth();
  }, [bootAuth]);

  useEffect(() => {
    const onPopState = () => {
      const p = window.location.pathname || '/home';
      useNPostStore.setState({ route: p });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (isBooting || !currentUserId) return;
    let ws: WebSocket | null = null;
    try {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.onopen = () => {
        ws?.send(JSON.stringify({ type: 'PRESENCE_HELLO', userId: currentUserId }));
      };
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data) as {
            type: string;
            payload?: {
              userId?: string;
              notificationId?: string;
              title?: string;
              body?: string;
              targetRoute?: string | null;
            };
          };
          if (msg.type === 'NOTIFICATION_NEW') {
            if (msg.payload?.userId && msg.payload.userId !== currentUserId) {
              return;
            }
            setUnreadNotifications(useNPostStore.getState().unreadNotifications + 1);
            if (msg.payload?.title && msg.payload?.body) {
              void showLocalPushNotification({
                title: msg.payload.title,
                body: msg.payload.body,
                targetRoute: msg.payload.targetRoute,
                tag: msg.payload.notificationId || 'npost-push',
                onClickNavigate: (target) => useNPostStore.getState().navigate(target),
              });
            }
          }
        } catch {
          // Ignore malformed websocket frames
        }
      };
      ws.onerror = () => {
        // Gracefully ignore when hosted on serverless runtimes without WebSocket upgrades
      };
    } catch {
      // Ignore WebSocket initialization errors
    }
    return () => {
      try {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'PRESENCE_BYE' }));
        }
      } catch {
        // Ignore close errors
      }
      ws?.close();
    };
  }, [isBooting, currentUserId, setUnreadNotifications]);

  useEffect(() => {
    if (isBooting || !currentUserId) return;

    const pingOnline = () => {
      apiFetch('/api/v1/auth/presence', {
        method: 'POST',
        body: JSON.stringify({ active: true }),
      }).catch(() => undefined);
    };

    const pingOffline = () => {
      const token = getAuthToken();
      if (!token) return;
      fetch('/api/v1/auth/presence', {
        method: 'POST',
        keepalive: true,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ active: false }),
      }).catch(() => undefined);
    };

    if (document.visibilityState === 'visible') {
      pingOnline();
    }

    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        pingOnline();
      }
    }, 45_000);

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        pingOnline();
      } else {
        pingOffline();
      }
    };

    window.addEventListener('pagehide', pingOffline);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener('pagehide', pingOffline);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      pingOffline();
    };
  }, [isBooting, currentUserId]);

  if (isBooting) {
    return (
      <div className="min-h-screen bg-[#09080F] text-white flex flex-col items-center justify-center gap-3 p-6">
        <div className="font-display text-3xl font-bold tracking-tight">
          NPost<span className="text-[#B14AFF]">.</span>
        </div>
        <p className="text-xs text-[#A5A0B5]">Verifying Telegram Mini App session...</p>
      </div>
    );
  }

  if (authError) {
    return (
      <div className="min-h-screen bg-[#09080F] text-white flex items-center justify-center p-6">
        <div className="npost-card rounded-3xl p-6 max-w-sm text-center space-y-3">
          <h1 className="font-display text-lg font-bold">
            {previewDisabled ? 'Open in Telegram Mini App' : 'Session Verification Failed'}
          </h1>
          <p className="text-xs text-[#A5A0B5] leading-relaxed">{authError}</p>
          {previewDisabled && botUsername && (
            <a
              href={`https://t.me/${botUsername}`}
              target="_blank"
              rel="noopener noreferrer"
              className="block w-full py-3 rounded-xl npost-gradient text-xs font-semibold text-white"
            >
              Open @{botUsername} in Telegram
            </a>
          )}
          <button
            type="button"
            onClick={() => bootAuth()}
            className={`w-full py-3 rounded-xl text-xs font-semibold ${
              previewDisabled
                ? 'bg-[#211B32] text-[#A5A0B5] border border-white/10'
                : 'npost-gradient text-white'
            }`}
          >
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  const pathname = route.split('?')[0];

  const renderRoute = () => {
    if (pathname === '/' || pathname === '/home') return <HomeScreen />;
    if (pathname === '/explore') return <ExploreScreen />;
    if (pathname === '/create-post') return <CreatePostScreen />;
    if (pathname.startsWith('/post/')) return <PostDetailScreen postId={pathname.slice(6)} />;
    if (pathname === '/streak') return <ConnectionsScreen />;
    if (pathname === '/streak/create-group') return <CreateGroupScreen />;
    if (pathname.startsWith('/streak/friend/'))
      return <FriendStreakDetailScreen streakId={pathname.slice('/streak/friend/'.length)} />;
    if (pathname.startsWith('/streak/couple/'))
      return <CoupleStreakDetailScreen streakId={pathname.slice('/streak/couple/'.length)} />;
    if (pathname.startsWith('/streak/group/'))
      return <GroupStreakDetailScreen groupId={pathname.slice('/streak/group/'.length)} />;
    if (pathname === '/board') return <LeaderboardScreen />;
    if (pathname === '/profile') return <ProfileScreen />;
    if (pathname.startsWith('/profile/'))
      return <ProfileScreen username={pathname.slice('/profile/'.length)} />;
    if (pathname === '/notifications') return <NotificationsScreen />;
    if (pathname === '/wallet') return <WalletScreen />;
    if (pathname === '/shop') return <ShopScreen />;
    if (pathname === '/send-gift') return <SendGiftScreen />;
    if (pathname.startsWith('/send-gift/'))
      return <SendGiftScreen initialRecipientId={pathname.slice('/send-gift/'.length)} />;
    if (pathname === '/premium') return <PremiumScreen />;
    if (pathname === '/settings') return <SettingsScreen />;

    // Integrated Admin & Developer Console routes
    if (pathname === '/admin' || pathname === '/admin/dashboard')
      return <AdminDashboardView mode="dashboard" />;
    if (pathname === '/admin/analytics') return <AdminDashboardView mode="analytics" />;
    if (pathname === '/admin/users') return <AdminUsersView />;
    if (pathname === '/admin/posts' || pathname === '/admin/comments')
      return <AdminModerationView tab="posts" />;
    if (pathname === '/admin/reports') return <AdminModerationView tab="reports" />;
    if (pathname === '/admin/streaks' || pathname === '/admin/groups') return <AdminStreaksView />;
    if (pathname === '/admin/gifts') return <AdminEconomyView mode="gifts" />;
    if (
      pathname === '/admin/wallet' ||
      pathname === '/admin/transactions' ||
      pathname === '/admin/coins' ||
      pathname === '/admin/premium' ||
      pathname === '/admin/achievements'
    )
      return <AdminEconomyView mode="wallet" />;
    if (pathname === '/admin/announcements' || pathname === '/admin/notifications')
      return <AdminAnnouncementsView />;
    if (pathname === '/admin/roles' || pathname === '/admin/permissions')
      return <AdminRolesView />;
    if (pathname === '/admin/audit-logs') return <AdminAuditLogsView />;
    if (pathname === '/admin/settings') return <AdminSystemSettingsView />;
    if (pathname === '/admin/developer-config') return <AdminDeveloperConfigView />;

    return (
      <div className="min-h-screen bg-[#09080F] text-white flex flex-col items-center justify-center p-6 gap-4">
        <p className="font-display text-lg font-bold">Page not found</p>
        <button
          type="button"
          onClick={() => navigate('/home')}
          className="px-5 py-2.5 rounded-xl npost-gradient text-xs font-semibold text-white"
        >
          Go to Home
        </button>
      </div>
    );
  };

  return (
    <>
      <Suspense fallback={<RouteLoadingFallback />}>{renderRoute()}</Suspense>
      <ConfirmationSheets />
    </>
  );
}
