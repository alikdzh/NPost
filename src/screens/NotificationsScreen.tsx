import { useCallback, useEffect, useState } from 'react';
import { Award, CheckCheck, Flame, Gift, Heart, MessageCircle } from 'lucide-react';
import type { NotificationDTO } from '../shared/types';
import { apiFetch } from '../lib/api';
import { useNPostStore } from '../stores/useNPostStore';
import { AppShell } from '../components/layout/AppShell';
import { RoleBadge, UserAvatar } from '../components/badges/RoleBadge';

export function NotificationsScreen() {
  const { setUnreadNotifications, showToast, navigate } = useNPostStore();
  const [category, setCategory] = useState<'ALL' | 'SOCIAL' | 'STREAK' | 'GIFTS'>('ALL');
  const [items, setItems] = useState<NotificationDTO[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ notifications?: NotificationDTO[]; unreadCount?: number }>(
        `/api/v1/notifications?category=${category}`
      );
      setItems(Array.isArray(res.notifications) ? res.notifications : []);
      if (category === 'ALL' && typeof res.unreadCount === 'number') {
        setUnreadNotifications(res.unreadCount);
      }
    } catch {
      // Ignore transient errors
    } finally {
      setLoading(false);
    }
  }, [category, setUnreadNotifications]);

  useEffect(() => {
    load();
  }, [load]);

  const markAllRead = async () => {
    await apiFetch('/api/v1/notifications/read-all', { method: 'POST' });
    setUnreadNotifications(0);
    setItems((prev) => prev.map((n) => ({ ...n, isRead: true })));
  };

  const respondInvite = async (invId: string, action: 'ACCEPT' | 'DECLINE') => {
    try {
      await apiFetch(`/api/v1/streaks/invitations/${invId}/respond`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      showToast(action === 'ACCEPT' ? 'Streak invitation accepted!' : 'Invitation declined.', 'success');
      await load();
    } catch {
      showToast('Unable to process invitation.', 'error');
    }
  };

  return (
    <AppShell title="Notifications" showBack>
      <div className="p-4 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 p-1 rounded-xl bg-[#12101C] border border-white/[0.08]">
            {(['ALL', 'SOCIAL', 'STREAK', 'GIFTS'] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                  category === cat ? 'bg-[#211B32] text-white' : 'text-[#706B80] hover:text-[#A5A0B5]'
                }`}
              >
                {cat === 'ALL' ? 'All' : cat.charAt(0) + cat.slice(1).toLowerCase()}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={markAllRead}
            className="text-xs text-[#B14AFF] hover:underline flex items-center gap-1 shrink-0"
          >
            <CheckCheck className="w-3.5 h-3.5" />
            <span>Mark read</span>
          </button>
        </div>

        {loading ? (
          <p className="text-sm text-[#A5A0B5] py-6">Loading notifications...</p>
        ) : items.length === 0 ? (
          <p className="text-sm text-[#706B80] py-10 text-center">You’re all caught up.</p>
        ) : (
          <div className="npost-card rounded-2xl divide-y divide-white/[0.06]">
            {items.map((n) => (
              <div
                key={n.id}
                className={`p-4 flex items-start gap-3 ${!n.isRead ? 'bg-[#8B35F5]/[0.04]' : ''}`}
              >
                {n.actor ? (
                  <button
                    type="button"
                    onClick={() => navigate(`/profile/${n.actor!.username}`)}
                    className="shrink-0 rounded-full"
                  >
                    <UserAvatar user={n.actor} size="sm" />
                  </button>
                ) : (
                  <div className="w-9 h-9 rounded-full bg-[#211B32] flex items-center justify-center text-[#B14AFF] shrink-0">
                    {n.category === 'GIFTS' ? (
                      <Gift className="w-4 h-4" />
                    ) : n.type === 'ACHIEVEMENT' ? (
                      <Award className="w-4 h-4" />
                    ) : n.category === 'STREAK' ? (
                      <Flame className="w-4 h-4" />
                    ) : n.type === 'COMMENT' ? (
                      <MessageCircle className="w-4 h-4" />
                    ) : (
                      <Heart className="w-4 h-4" />
                    )}
                  </div>
                )}

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <p className="text-sm font-semibold text-white">{n.title}</p>
                    {n.actor && <RoleBadge role={n.actor.role} />}
                  </div>
                  <p className="text-xs text-[#A5A0B5] mt-0.5 leading-relaxed">{n.body}</p>

                  {n.actionRequired && n.actionRequired.status === 'PENDING' && (
                    <div className="flex items-center gap-2 mt-2.5">
                      <button
                        type="button"
                        onClick={() => respondInvite(n.actionRequired!.invitationId, 'ACCEPT')}
                        className="px-4 py-1.5 rounded-lg npost-gradient text-xs font-semibold text-white"
                      >
                        Accept
                      </button>
                      <button
                        type="button"
                        onClick={() => respondInvite(n.actionRequired!.invitationId, 'DECLINE')}
                        className="px-4 py-1.5 rounded-lg bg-[#211B32] text-xs font-medium text-[#A5A0B5] hover:text-white"
                      >
                        Decline
                      </button>
                    </div>
                  )}

                  {n.actionRequired && n.actionRequired.status !== 'PENDING' && (
                    <p className="text-[11px] text-[#B14AFF] mt-1 font-medium">
                      Invitation {n.actionRequired.status.toLowerCase()}
                    </p>
                  )}
                </div>

                <span className="text-[11px] text-[#706B80] shrink-0 tabular-nums">
                  {new Date(n.createdAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </AppShell>
  );
}
