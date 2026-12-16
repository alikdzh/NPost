import { useEffect, useMemo, useState } from 'react';
import { AtSign, BellRing, Check, ChevronRight, Clock, Crown, Shield, Wallet } from 'lucide-react';
import type { UserProfileDTO, UserSettingsDTO } from '../shared/types';
import { apiFetch } from '../lib/api';
import {
  getBrowserNotificationPermission,
  requestBrowserNotificationPermission,
  showLocalPushNotification,
  type BrowserPushPermission,
} from '../lib/pushNotifications';
import { useNPostStore } from '../stores/useNPostStore';
import { AppShell } from '../components/layout/AppShell';
import { RoleBadge, UserAvatar } from '../components/badges/RoleBadge';
import { NPostSelect, type NPostSelectOption } from '../components/ui/NPostSelect';

const HOUR_OPTIONS: NPostSelectOption[] = Array.from({ length: 24 }, (_, h) => {
  const val = String(h).padStart(2, '0');
  return { value: val, label: `${val}:00`.slice(0, 2) };
});

const BASE_MINUTE_VALUES = ['00', '05', '10', '15', '20', '25', '30', '35', '40', '45', '50', '55'];

const COMMON_TIMEZONES = [
  'Asia/Jakarta',
  'Asia/Makassar',
  'Asia/Jayapura',
  'Asia/Singapore',
  'Asia/Kuala_Lumpur',
  'Asia/Bangkok',
  'Asia/Tokyo',
  'UTC',
  'Europe/London',
  'America/New_York',
  'America/Los_Angeles',
];

function getBrowserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function SettingsScreen() {
  const {
    currentUser,
    navigate,
    refreshUser,
    showToast,
    authMode,
    previewAccounts,
    switchPreviewAccount,
    botUsername,
  } = useNPostStore();
  const [settings, setSettings] = useState<UserSettingsDTO | null>(null);
  const [usernameInput, setUsernameInput] = useState(currentUser?.username || '');
  const [savingUsername, setSavingUsername] = useState(false);
  const [testingReminder, setTestingReminder] = useState(false);
  const [pushPermission, setPushPermission] = useState<BrowserPushPermission>(() =>
    getBrowserNotificationPermission()
  );

  const browserTz = useMemo(() => getBrowserTimeZone(), []);

  useEffect(() => {
    setUsernameInput(currentUser?.username || '');
  }, [currentUser?.username]);

  useEffect(() => {
    apiFetch<{ settings: UserSettingsDTO }>('/api/v1/settings')
      .then((res) => setSettings(res.settings))
      .catch(() => undefined);
  }, []);

  const handleSaveUsername = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = usernameInput.trim().replace(/^@+/, '').toLowerCase();
    if (!cleaned || savingUsername) return;
    if (cleaned === currentUser?.username) {
      showToast('That is already your current username.', 'info');
      return;
    }
    setSavingUsername(true);
    try {
      const res = await apiFetch<{ profile: UserProfileDTO }>('/api/v1/profiles/me', {
        method: 'PATCH',
        body: JSON.stringify({ username: cleaned }),
      });
      setUsernameInput(res.profile.username);
      await refreshUser();
      showToast(`Username updated to @${res.profile.username}`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update username.', 'error');
    } finally {
      setSavingUsername(false);
    }
  };

  const updateSetting = async (patch: Partial<UserSettingsDTO>) => {
    if (!settings) return;
    const prev = settings;
    const next = { ...settings, ...patch };
    setSettings(next);
    try {
      const res = await apiFetch<{ ok: boolean; settings?: UserSettingsDTO }>('/api/v1/settings', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      if (res.settings) {
        setSettings(res.settings);
      }
      showToast('Preferences saved', 'success');
    } catch (err) {
      setSettings(prev);
      showToast(err instanceof Error ? err.message : 'Failed to save setting.', 'error');
    }
  };

  const handleEnableBrowserPush = async () => {
    const next = await requestBrowserNotificationPermission();
    setPushPermission(next);
    if (next === 'granted') {
      showToast('Browser push notifications enabled!', 'success');
    } else if (next === 'denied') {
      showToast('Browser notifications blocked. Allow them in your browser site settings.', 'info');
    }
  };

  const handleTestReminder = async () => {
    if (testingReminder) return;
    setTestingReminder(true);
    try {
      let perm = pushPermission;
      if (perm === 'default') {
        perm = await requestBrowserNotificationPermission();
        setPushPermission(perm);
      }
      const res = await apiFetch<{
        ok: boolean;
        botDelivered: boolean;
        botError?: string;
        title?: string;
        body?: string;
        targetRoute?: string;
      }>('/api/v1/settings/test-streak-reminder', { method: 'POST' });

      if (perm === 'granted' && res.title && res.body) {
        void showLocalPushNotification({
          title: res.title,
          body: res.body,
          targetRoute: res.targetRoute || '/streak',
          tag: 'npost-test-reminder',
          onClickNavigate: (r) => navigate(r),
        });
      }

      if (res.botDelivered) {
        showToast('Test reminder sent to Notifications & Telegram Bot!', 'success');
      } else if (res.botError) {
        showToast(`In-app reminder sent. Bot DM: ${res.botError}`, 'info');
      } else {
        showToast('Test reminder sent to your Notifications inbox.', 'success');
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to send test reminder.', 'error');
    } finally {
      setTestingReminder(false);
    }
  };

  const reminderTime = settings?.streakReminderTime || '20:00';
  const [reminderHour, reminderMinute] = reminderTime.split(':');

  const minuteOptions: NPostSelectOption[] = useMemo(() => {
    const set = new Set(BASE_MINUTE_VALUES);
    if (reminderMinute && /^\d{2}$/.test(reminderMinute)) {
      set.add(reminderMinute);
    }
    return Array.from(set)
      .sort()
      .map((m) => ({ value: m, label: m }));
  }, [reminderMinute]);

  const timezoneOptions: NPostSelectOption[] = useMemo(() => {
    const list = new Set<string>([
      ...(settings?.timezone ? [settings.timezone] : []),
      browserTz,
      ...COMMON_TIMEZONES,
    ]);
    return Array.from(list)
      .filter(Boolean)
      .map((tz) => ({
        value: tz,
        label: tz === browserTz ? `${tz} (Device)` : tz,
      }));
  }, [settings?.timezone, browserTz]);

  const isStaff = currentUser && currentUser.role !== 'USER';

  return (
    <AppShell title="Settings" showBack>
      <div className="p-4 space-y-6 max-w-lg mx-auto">
        {/* Account Card */}
        {currentUser && (
          <button
            type="button"
            onClick={() => navigate('/profile')}
            className="w-full npost-card rounded-2xl p-4 flex items-center justify-between gap-3 text-left hover:border-white/20"
          >
            <div className="flex items-center gap-3 min-w-0">
              <UserAvatar user={currentUser} size="md" />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-display text-sm font-semibold text-white truncate">
                    {currentUser.displayName}
                  </span>
                  <RoleBadge role={currentUser.role} />
                </div>
                <p className="text-xs text-[#706B80] truncate">@{currentUser.username}</p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-[#706B80]" />
          </button>
        )}

        {/* Profile Settings — Editable Username */}
        {currentUser && (
          <section className="space-y-2">
            <h2 className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
              Profile Settings
            </h2>
            <form onSubmit={handleSaveUsername} className="npost-card rounded-2xl p-4 space-y-3">
              <div>
                <label htmlFor="settings-username" className="block text-sm font-medium text-white">
                  Change Username
                </label>
                <p className="text-xs text-[#706B80] mt-0.5">
                  3–24 characters using lowercase letters, numbers, or underscores.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative flex-1 min-w-0">
                  <AtSign className="w-4 h-4 text-[#706B80] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="settings-username"
                    type="text"
                    value={usernameInput}
                    onChange={(e) =>
                      setUsernameInput(e.target.value.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase())
                    }
                    minLength={3}
                    maxLength={24}
                    required
                    placeholder="your_username"
                    className="w-full bg-[#12101C] border border-white/10 rounded-xl pl-9 pr-3 py-2.5 text-sm text-white font-mono-num focus:outline-none focus:border-[#B14AFF]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={
                    savingUsername ||
                    usernameInput.trim().length < 3 ||
                    usernameInput.trim().toLowerCase() === currentUser.username
                  }
                  className="px-4 py-2.5 rounded-xl npost-gradient disabled:opacity-40 text-xs font-semibold text-white inline-flex items-center gap-1.5 min-h-[42px] shrink-0"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{savingUsername ? 'Saving...' : 'Save'}</span>
                </button>
              </div>
            </form>
          </section>
        )}

        {/* Integrated Admin & Developer Console Entry (Only for authorized elevated roles) */}
        {isStaff && (
          <section className="space-y-2">
            <h2 className="text-[11px] font-semibold tracking-wider uppercase text-[#B14AFF]">
              Administration
            </h2>
            <button
              type="button"
              onClick={() => navigate('/admin/dashboard')}
              className="w-full rounded-2xl p-4 bg-[#8B35F5]/15 border border-[#B14AFF]/35 flex items-center justify-between gap-3 text-left hover:bg-[#8B35F5]/25"
            >
              <div className="flex items-center gap-3">
                <Shield className="w-5 h-5 text-[#B14AFF]" />
                <div>
                  <p className="text-sm font-semibold text-white">
                    Open {currentUser.role === 'DEVELOPER' ? 'Developer & Admin' : 'Admin'} Console
                  </p>
                  <p className="text-xs text-[#A5A0B5]">
                    Protected NPost management workspace
                  </p>
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-[#D4A6FF]" />
            </button>
          </section>
        )}

        {/* Economy Shortcuts */}
        <section className="space-y-2">
          <h2 className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
            Account & Economy
          </h2>
          <div className="npost-card rounded-2xl divide-y divide-white/[0.06]">
            <button
              type="button"
              onClick={() => navigate('/wallet')}
              className="w-full px-4 py-3.5 flex items-center justify-between text-sm text-white hover:bg-white/[0.02]"
            >
              <span className="flex items-center gap-2.5">
                <Wallet className="w-4 h-4 text-[#B14AFF]" />
                <span>NPost Wallet & Coins</span>
              </span>
              <ChevronRight className="w-4 h-4 text-[#706B80]" />
            </button>
            <button
              type="button"
              onClick={() => navigate('/premium')}
              className="w-full px-4 py-3.5 flex items-center justify-between text-sm text-white hover:bg-white/[0.02]"
            >
              <span className="flex items-center gap-2.5">
                <Crown className="w-4 h-4 text-[#B14AFF]" />
                <span>NPost Premium Membership</span>
              </span>
              <ChevronRight className="w-4 h-4 text-[#706B80]" />
            </button>
          </div>
        </section>

        {/* Preferences */}
        {settings && (
          <section className="space-y-2">
            <h2 className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
              Preferences
            </h2>
            <div className="npost-card rounded-2xl divide-y divide-white/[0.06] text-sm">
              <div className="px-4 py-3.5 flex items-center justify-between gap-3">
                <div>
                  <p className="text-white font-medium">Profile Visibility</p>
                  <p className="text-xs text-[#706B80]">Who can view your streak showcase</p>
                </div>
                <NPostSelect
                  ariaLabel="Profile visibility"
                  value={settings.privacyProfileVisibility}
                  onChange={(val) =>
                    updateSetting({
                      privacyProfileVisibility: val as 'PUBLIC' | 'FOLLOWERS_ONLY',
                    })
                  }
                  options={[
                    { value: 'PUBLIC', label: 'Public' },
                    { value: 'FOLLOWERS_ONLY', label: 'Followers only' },
                  ]}
                />
              </div>

              <label className="px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <p className="text-white font-medium">Telegram Bot Reminders</p>
                  <p className="text-xs text-[#706B80]">
                    {botUsername
                      ? `Receive offline alerts & streak pushes via @${botUsername}`
                      : 'Receive offline alerts & streak pushes via Telegram Bot'}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.notificationsTelegramBot}
                  onChange={(e) => updateSetting({ notificationsTelegramBot: e.target.checked })}
                  className="w-4 h-4 accent-[#8B35F5]"
                />
              </label>

              <label className="px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <p className="text-white font-medium">Streak Partner Check-In Alerts</p>
                  <p className="text-xs text-[#706B80]">
                    Notify when your friend, couple, or group partner checks in
                  </p>
                </div>
                <input
                  type="checkbox"
                  aria-label="Streak partner check-in alerts"
                  checked={settings.notificationsStreaks}
                  onChange={(e) => updateSetting({ notificationsStreaks: e.target.checked })}
                  className="w-4 h-4 accent-[#8B35F5]"
                />
              </label>

              <label className="px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <p className="text-white font-medium">Followed Account Post & Social Alerts</p>
                  <p className="text-xs text-[#706B80]">
                    Notify when accounts you follow publish a post, like, or comment
                  </p>
                </div>
                <input
                  type="checkbox"
                  aria-label="Followed account post and social alerts"
                  checked={settings.notificationsSocial}
                  onChange={(e) => updateSetting({ notificationsSocial: e.target.checked })}
                  className="w-4 h-4 accent-[#8B35F5]"
                />
              </label>

              {/* Daily Streak Push Reminder Time Settings */}
              <div className="px-4 py-3.5 space-y-3">
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <div className="min-w-0">
                    <p className="text-white font-medium flex items-center gap-1.5">
                      <BellRing className="w-4 h-4 text-[#B14AFF] shrink-0" />
                      <span>Daily Streak Reminder</span>
                    </p>
                    <p className="text-xs text-[#706B80] mt-0.5">
                      {settings.streakReminderEnabled
                        ? `Push notification at ${reminderTime} (${settings.timezone}) for unchecked streaks`
                        : 'Daily streak push reminder is paused'}
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    aria-label="Enable daily streak reminder"
                    checked={settings.streakReminderEnabled}
                    onChange={(e) => {
                      const enabled = e.target.checked;
                      if (enabled && pushPermission === 'default') {
                        void requestBrowserNotificationPermission().then(setPushPermission);
                      }
                      void updateSetting({
                        streakReminderEnabled: enabled,
                        ...(settings.timezone === 'UTC' && browserTz !== 'UTC'
                          ? { timezone: browserTz }
                          : {}),
                      });
                    }}
                    className="w-4 h-4 accent-[#8B35F5] shrink-0"
                  />
                </label>

                <div
                  className={`rounded-xl bg-[#12101C] border border-white/[0.06] p-3 space-y-3 transition-opacity ${
                    settings.streakReminderEnabled ? 'opacity-100' : 'opacity-50 pointer-events-none'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs text-[#A5A0B5]">
                      <Clock className="w-3.5 h-3.5 text-[#D4A6FF]" />
                      <span>Reminder Time</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <NPostSelect
                        id="streak-reminder-hour"
                        ariaLabel="Reminder hour"
                        value={reminderHour || '20'}
                        onChange={(hour) =>
                          updateSetting({
                            streakReminderTime: `${hour}:${reminderMinute || '00'}`,
                            ...(settings.timezone === 'UTC' && browserTz !== 'UTC'
                              ? { timezone: browserTz }
                              : {}),
                          })
                        }
                        options={HOUR_OPTIONS}
                        buttonClassName="min-w-[66px] font-mono-num"
                      />
                      <span className="text-[#A5A0B5] font-mono-num font-semibold">:</span>
                      <NPostSelect
                        id="streak-reminder-minute"
                        ariaLabel="Reminder minute"
                        value={reminderMinute || '00'}
                        onChange={(minute) =>
                          updateSetting({
                            streakReminderTime: `${reminderHour || '20'}:${minute}`,
                            ...(settings.timezone === 'UTC' && browserTz !== 'UTC'
                              ? { timezone: browserTz }
                              : {}),
                          })
                        }
                        options={minuteOptions}
                        buttonClassName="min-w-[66px] font-mono-num"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
                    <span className="text-xs text-[#A5A0B5]">Local Timezone</span>
                    <div className="flex items-center gap-1.5 max-w-full">
                      <NPostSelect
                        id="streak-reminder-timezone"
                        ariaLabel="Reminder timezone"
                        value={settings.timezone || 'UTC'}
                        onChange={(tz) => updateSetting({ timezone: tz })}
                        options={timezoneOptions}
                        buttonClassName="max-w-[185px]"
                      />
                      <button
                        type="button"
                        onClick={handleTestReminder}
                        disabled={testingReminder}
                        className="px-2.5 py-2 rounded-xl bg-[#251E3D] hover:bg-[#2E254B] border border-white/15 text-[11px] font-semibold text-[#D4A6FF] disabled:opacity-40 shrink-0"
                      >
                        {testingReminder ? 'Sending...' : 'Test'}
                      </button>
                    </div>
                  </div>

                  {pushPermission !== 'unsupported' && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/[0.06]">
                      <span className="text-xs text-[#A5A0B5]">Browser Push Alerts</span>
                      {pushPermission === 'granted' ? (
                        <span className="text-[11px] font-medium text-[#34D399]">Allowed</span>
                      ) : pushPermission === 'denied' ? (
                        <span className="text-[11px] text-[#706B80]">Blocked in browser</span>
                      ) : (
                        <button
                          type="button"
                          onClick={handleEnableBrowserPush}
                          className="px-2.5 py-1.5 rounded-lg bg-[#8B35F5]/20 hover:bg-[#8B35F5]/30 border border-[#B14AFF]/40 text-[11px] font-semibold text-[#D4A6FF]"
                        >
                          Allow Push
                        </button>
                      )}
                    </div>
                  )}

                  <p className="text-[11px] text-[#706B80] leading-relaxed pt-1 border-t border-white/[0.06]">
                    Includes a final-hour Telegram bot & push warning at 23:00 before midnight if any active streak is still unchecked.
                  </p>
                </div>
              </div>

              <div className="px-4 py-3.5 flex items-center justify-between gap-3">
                <div>
                  <p className="text-white font-medium">Language</p>
                  <p className="text-xs text-[#706B80]">Interface display language</p>
                </div>
                <NPostSelect
                  ariaLabel="Language"
                  value={settings.language}
                  onChange={(val) => updateSetting({ language: val as 'en' | 'id' })}
                  options={[
                    { value: 'en', label: 'English' },
                    { value: 'id', label: 'Bahasa Indonesia' },
                  ]}
                />
              </div>
            </div>
          </section>
        )}

        {/* Preview Role Switcher for Mobile */}
        {authMode === 'PREVIEW_SESSION' && previewAccounts.length > 0 && (
          <section className="space-y-2 xl:hidden">
            <h2 className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
              Preview Account & Role
            </h2>
            <div className="npost-card rounded-2xl p-4">
              <NPostSelect
                ariaLabel="Switch preview account"
                value={currentUser?.username || ''}
                onChange={(val) => switchPreviewAccount(val)}
                className="w-full"
                buttonClassName="w-full"
                align="left"
                options={previewAccounts.map((acc) => ({
                  value: acc.username,
                  label: `${acc.displayName} (@${acc.username}) · ${acc.role}`,
                }))}
              />
            </div>
          </section>
        )}

        {/* About */}
        <section className="space-y-2">
          <h2 className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
            About
          </h2>
          <div className="npost-card rounded-2xl divide-y divide-white/[0.06] text-sm">
            <div className="px-4 py-3.5 flex items-center justify-between">
              <span className="text-white">About NPost</span>
              <span className="text-xs text-[#706B80]">Telegram Mini App</span>
            </div>
            <div className="px-4 py-3.5 flex items-center justify-between">
              <span className="text-white">App Version</span>
              <span className="font-mono-num text-xs text-[#A5A0B5]">Version 2.0.0</span>
            </div>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
