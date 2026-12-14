import { create } from 'zustand';
import type { PermissionKey, UserProfileDTO } from '../shared/types';
import { apiFetch, getTelegramInitData, getTelegramWebApp, setAuthToken } from '../lib/api';

export type SheetModal =
  | { kind: 'CHECKIN_SUCCESS'; days: number; nextMilestone: number; coins: number }
  | { kind: 'GROUP_READY'; groupId: string; groupName: string }
  | { kind: 'GIFT_SENT'; giftName: string; recipientName: string }
  | { kind: 'POST_LIVE'; postId: string }
  | { kind: 'PREMIUM_SELECTED'; plan: 'WEEKLY' | 'MONTHLY'; expiresAt: string }
  | { kind: 'LEFT_GROUP'; groupName: string }
  | { kind: 'INVITE_SENT'; recipientName: string }
  | { kind: 'INSUFFICIENT_COINS'; cost: number; shortfall: number }
  | { kind: 'CONFIRM_LEAVE_GROUP'; groupId: string; groupName: string; onConfirm: () => Promise<void> }
  | null;

export interface PreviewAccountOption {
  id: string;
  username: string;
  displayName: string;
  avatarInitials: string;
  avatarColor: string;
  role: string;
}

interface NPostState {
  currentUser: UserProfileDTO | null;
  permissions: PermissionKey[];
  authMode: 'TELEGRAM_MINI_APP' | 'PREVIEW_SESSION' | null;
  previewAccounts: PreviewAccountOption[];
  isBooting: boolean;
  authError: string | null;
  previewDisabled: boolean;
  botUsername: string;
  route: string;
  history: string[];
  unreadNotifications: number;
  modal: SheetModal;
  toast: { message: string; tone: 'success' | 'error' | 'info' } | null;

  bootAuth: () => Promise<void>;
  switchPreviewAccount: (username: string) => Promise<void>;
  refreshUser: () => Promise<void>;
  navigate: (to: string) => void;
  goBack: () => void;
  setUnreadNotifications: (count: number) => void;
  openModal: (modal: SheetModal) => void;
  showToast: (message: string, tone?: 'success' | 'error' | 'info') => void;
}

function normalizeInitialRoute(): string {
  const path = window.location.pathname;
  if (!path || path === '/') return '/home';
  return path;
}

export const useNPostStore = create<NPostState>((set, get) => ({
  currentUser: null,
  permissions: [],
  authMode: null,
  previewAccounts: [],
  isBooting: true,
  authError: null,
  previewDisabled: false,
  botUsername: '',
  route: normalizeInitialRoute(),
  history: ['/home'],
  unreadNotifications: 0,
  modal: null,
  toast: null,

  bootAuth: async () => {
    set({ isBooting: true, authError: null, previewDisabled: false });
    try {
      const tg = getTelegramWebApp();
      tg?.ready?.();
      tg?.expand?.();
      if (tg?.isVersionAtLeast?.('7.7')) {
        tg.disableVerticalSwipes?.();
      }

      const previewRes = await apiFetch<{
        accounts: PreviewAccountOption[];
        previewEnabled?: boolean;
        botUsername?: string;
      }>('/api/v1/auth/preview-accounts').catch(() => ({
        accounts: [] as PreviewAccountOption[],
        previewEnabled: true,
        botUsername: '',
      }));

      const botUsername = previewRes.botUsername || '';
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      let sessionData: {
        token: string;
        user: UserProfileDTO;
        permissions: PermissionKey[];
        authMode: 'TELEGRAM_MINI_APP' | 'PREVIEW_SESSION';
      };

      const initData = getTelegramInitData();
      if (initData) {
        sessionData = await apiFetch('/api/v1/auth/telegram', {
          method: 'POST',
          body: JSON.stringify({ initData, timezone: tz }),
        });
      } else if (previewRes.previewEnabled === false || (previewRes.accounts ?? []).length === 0) {
        const handleLabel = botUsername ? `@${botUsername}` : 'your Telegram bot';
        set({
          isBooting: false,
          previewDisabled: true,
          botUsername,
          authError: `Open NPost from ${handleLabel} inside Telegram to sign in.`,
        });
        return;
      } else {
        sessionData = await apiFetch('/api/v1/auth/preview', {
          method: 'POST',
          body: JSON.stringify({ username: previewRes.accounts[0].username }),
        });
      }

      setAuthToken(sessionData.token);

      const notifRes = await apiFetch<{ unreadCount: number }>('/api/v1/notifications').catch(
        () => ({ unreadCount: 0 })
      );

      set({
        currentUser: sessionData.user,
        permissions: sessionData.permissions ?? [],
        authMode: sessionData.authMode,
        previewAccounts: previewRes.accounts ?? [],
        botUsername,
        unreadNotifications: notifRes.unreadCount ?? 0,
        isBooting: false,
      });
    } catch (err) {
      set({
        isBooting: false,
        authError: err instanceof Error ? err.message : 'Unable to authenticate NPost session.',
      });
    }
  },

  switchPreviewAccount: async (username: string) => {
    try {
      const data = await apiFetch<{
        token: string;
        user: UserProfileDTO;
        permissions: PermissionKey[];
        authMode: 'PREVIEW_SESSION';
      }>('/api/v1/auth/preview', {
        method: 'POST',
        body: JSON.stringify({ username }),
      });
      setAuthToken(data.token);
      const notifRes = await apiFetch<{ unreadCount: number }>('/api/v1/notifications').catch(
        () => ({ unreadCount: 0 })
      );
      set({
        currentUser: data.user,
        permissions: data.permissions ?? [],
        authMode: data.authMode,
        unreadNotifications: notifRes.unreadCount ?? 0,
      });
      if (get().route.startsWith('/admin') && data.user.role === 'USER') {
        get().navigate('/home');
      }
      get().showToast(`Signed in as ${data.user.displayName} (${data.user.role})`, 'info');
    } catch (err) {
      get().showToast(err instanceof Error ? err.message : 'Failed to switch account', 'error');
    }
  },

  refreshUser: async () => {
    try {
      const data = await apiFetch<{ user: UserProfileDTO; permissions: PermissionKey[] }>(
        '/api/v1/auth/me'
      );
      set({ currentUser: data.user, permissions: data.permissions ?? [] });
    } catch {
      // Ignore refresh failure
    }
  },

  navigate: (to: string) => {
    const clean = to.startsWith('/') ? to : `/${to}`;
    const { route, history } = get();
    if (route === clean) return;
    window.history.pushState({}, '', clean);
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    set({ route: clean, history: [...history.slice(-20), clean] });
  },

  goBack: () => {
    const { history } = get();
    if (history.length > 1) {
      const nextHistory = history.slice(0, -1);
      const target = nextHistory[nextHistory.length - 1] || '/home';
      window.history.pushState({}, '', target);
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
      set({ route: target, history: nextHistory });
    } else {
      window.history.pushState({}, '', '/home');
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
      set({ route: '/home', history: ['/home'] });
    }
  },

  setUnreadNotifications: (count: number) => set({ unreadNotifications: count }),

  openModal: (modal: SheetModal) => set({ modal }),

  showToast: (message: string, tone: 'success' | 'error' | 'info' = 'info') => {
    set({ toast: { message, tone } });
    setTimeout(() => {
      if (get().toast?.message === message) {
        set({ toast: null });
      }
    }, 3200);
  },
}));
