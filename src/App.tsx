import { useEffect } from 'react';
import { apiFetch, getAuthToken } from './lib/api';
import { useNPostStore } from './stores/useNPostStore';
import { ConfirmationSheets } from './components/modals/ConfirmationSheets';
import { HomeScreen } from './screens/HomeScreen';
import { PostDetailScreen } from './screens/PostDetailScreen';
import { CreatePostScreen } from './screens/CreatePostScreen';
import { ExploreScreen } from './screens/ExploreScreen';
import { ProfileScreen } from './screens/ProfileScreen';
import { ConnectionsScreen } from './screens/ConnectionsScreen';
import {
  CoupleStreakDetailScreen,
  FriendStreakDetailScreen,
  GroupStreakDetailScreen,
} from './screens/StreakDetailScreens';
import { CreateGroupScreen } from './screens/CreateGroupScreen';
import { LeaderboardScreen } from './screens/LeaderboardScreen';
import { WalletScreen } from './screens/WalletScreen';
import { SendGiftScreen, ShopScreen } from './screens/ShopAndGiftScreens';
import { PremiumScreen } from './screens/PremiumScreen';
import { NotificationsScreen } from './screens/NotificationsScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { AdminDashboardView } from './screens/admin/AdminDashboardViews';
import {
  AdminModerationView,
  AdminStreaksView,
  AdminUsersView,
} from './screens/admin/AdminOperationsViews';
import {
  AdminAnnouncementsView,
  AdminAuditLogsView,
  AdminEconomyView,
  AdminRolesView,
  AdminSystemSettingsView,
} from './screens/admin/AdminGovernanceViews';
import { AdminDeveloperConfigView } from './screens/admin/AdminDeveloperConfigView';

export default function App() {
  const {
    bootAuth,
    currentUser,
    isBooting,
    authError,
    previewDisabled,
    botUsername,
    route,
    navigate,
    setUnreadNotifications,
  } = useNPostStore();

  useEffect(() => {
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
    if (isBooting || !currentUser?.id) return;
    let ws: WebSocket | null = null;
    try {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.onopen = () => {
        ws?.send(JSON.stringify({ type: 'PRESENCE_HELLO', userId: currentUser.id }));
      };
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data) as { type: string };
          if (msg.type === 'NOTIFICATION_NEW') {
            setUnreadNotifications(useNPostStore.getState().unreadNotifications + 1);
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
  }, [isBooting, currentUser?.id, setUnreadNotifications]);

  useEffect(() => {
    if (isBooting || !currentUser?.id) return;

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
  }, [isBooting, currentUser?.id]);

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
      {renderRoute()}
      <ConfirmationSheets />
    </>
  );
}
