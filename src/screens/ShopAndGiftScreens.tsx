import { useEffect, useState } from 'react';
import { ArrowUpRight, Flame, Heart, Star, Trophy } from 'lucide-react';
import type { GiftCatalogItemDTO, PublicUserSummary, WalletSummaryDTO } from '../shared/types';
import { ApiError, apiFetch } from '../lib/api';
import { useNPostStore } from '../stores/useNPostStore';
import { AppShell } from '../components/layout/AppShell';
import { RoleBadge, UserAvatar } from '../components/badges/RoleBadge';

export function GiftGlyph({ icon, className = 'w-6 h-6' }: { icon: string; className?: string }) {
  if (icon === 'flame') return <Flame className={className} />;
  if (icon === 'heart') return <Heart className={className} />;
  if (icon === 'trophy') return <Trophy className={className} />;
  return <Star className={className} />;
}

export function ShopScreen() {
  const { navigate } = useNPostStore();
  const [gifts, setGifts] = useState<GiftCatalogItemDTO[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiFetch<{ gifts: GiftCatalogItemDTO[] }>('/api/v1/gifts')
      .then((res) => setGifts(res.gifts))
      .finally(() => setLoading(false));
  }, []);

  return (
    <AppShell title="Shop" showBack>
      <div className="p-4 space-y-5 max-w-lg mx-auto">
        <p className="text-xs text-[#A5A0B5]">Send a little appreciation.</p>

        <div className="space-y-2.5">
          <h2 className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
            Featured Gifts
          </h2>
          {loading ? (
            <p className="text-sm text-[#706B80]">Loading catalog...</p>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              {gifts.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => navigate(`/send-gift?gift=${g.id}`)}
                  className="npost-card rounded-2xl p-4 text-left space-y-4 hover:border-[#B14AFF]/40 transition-colors"
                >
                  <div className="w-11 h-11 rounded-2xl bg-[#211B32] flex items-center justify-center text-[#B14AFF]">
                    <GiftGlyph icon={g.icon} className="w-5 h-5" />
                  </div>
                  <div>
                    <p className="font-display text-sm font-semibold text-white">{g.name}</p>
                    <p className="text-xs text-[#A5A0B5] mt-0.5 tabular-nums">
                      {g.coinPrice} coins
                    </p>
                  </div>
                  <div className="flex items-center gap-1 text-xs font-medium text-[#B14AFF]">
                    <span>Send</span>
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => navigate('/premium')}
          className="w-full py-3.5 rounded-xl npost-gradient text-sm font-semibold text-white min-h-[48px]"
        >
          Support NPost
        </button>
        <p className="text-center text-xs text-[#706B80]">Gifts are purchased with NPost Coins.</p>
      </div>
    </AppShell>
  );
}

export function SendGiftScreen({ initialRecipientId }: { initialRecipientId?: string }) {
  const { openModal, showToast, route } = useNPostStore();
  const initialGiftId = new URLSearchParams(route.split('?')[1] || '').get('gift') || '';
  const [gifts, setGifts] = useState<GiftCatalogItemDTO[]>([]);
  const [people, setPeople] = useState<PublicUserSummary[]>([]);
  const [recipientId, setRecipientId] = useState(initialRecipientId || '');
  const [selectedGiftId, setSelectedGiftId] = useState(initialGiftId);
  const [message, setMessage] = useState('Keep that streak burning. You’re amazing!');
  const [balance, setBalance] = useState<number>(0);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    Promise.all([
      apiFetch<{ gifts: GiftCatalogItemDTO[] }>('/api/v1/gifts'),
      apiFetch<{ people: PublicUserSummary[] }>('/api/v1/explore'),
      apiFetch<WalletSummaryDTO>('/api/v1/wallet'),
    ]).then(([gRes, eRes, wRes]) => {
      setGifts(gRes.gifts);
      setPeople(eRes.people);
      setBalance(wRes.balance);
      if (!selectedGiftId && gRes.gifts[0]) setSelectedGiftId(gRes.gifts[0].id);
      if (!recipientId && eRes.people[0]) setRecipientId(eRes.people[0].id);
    });
  }, [recipientId, selectedGiftId]);

  const selectedGift = gifts.find((g) => g.id === selectedGiftId) || gifts[0];
  const selectedRecipient = people.find((p) => p.id === recipientId) || people[0];

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGift || !selectedRecipient || sending) return;
    setSending(true);
    try {
      const res = await apiFetch<{ giftName: string; recipientName: string; newBalance: number }>(
        '/api/v1/gifts/send',
        {
          method: 'POST',
          body: JSON.stringify({
            giftId: selectedGift.id,
            recipientId: selectedRecipient.id,
            message,
            idempotencyKey: `gift_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
          }),
        }
      );
      setBalance(res.newBalance);
      openModal({
        kind: 'GIFT_SENT',
        giftName: res.giftName,
        recipientName: res.recipientName,
      });
    } catch (err) {
      if (err instanceof ApiError && typeof err.data.shortfall === 'number' && err.data.shortfall > 0) {
        openModal({
          kind: 'INSUFFICIENT_COINS',
          cost: Number(err.data.giftPrice || selectedGift.coinPrice),
          shortfall: err.data.shortfall,
        });
      } else {
        showToast(err instanceof Error ? err.message : 'Unable to send gift.', 'error');
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <AppShell title="Send a gift" showBack>
      <form onSubmit={handleSend} className="p-4 space-y-5 max-w-lg mx-auto">
        {/* Recipient Selector */}
        <div className="space-y-1.5">
          <label
            htmlFor="gift-recipient"
            className="block text-[11px] font-semibold tracking-wider uppercase text-[#706B80]"
          >
            To
          </label>
          {selectedRecipient && (
            <div className="npost-card rounded-2xl p-3.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <UserAvatar user={selectedRecipient} size="md" />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-semibold text-white truncate">
                      {selectedRecipient.displayName}
                    </span>
                    <RoleBadge role={selectedRecipient.role} />
                  </div>
                  <p className="text-xs text-[#706B80]">@{selectedRecipient.username}</p>
                </div>
              </div>
              <select
                id="gift-recipient"
                value={recipientId}
                onChange={(e) => setRecipientId(e.target.value)}
                className="bg-[#211B32] border border-white/10 rounded-xl px-2.5 py-1.5 text-xs text-white"
              >
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Choose Gift */}
        <div className="space-y-2">
          <span className="block text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
            Choose Your Gift
          </span>
          <div className="grid grid-cols-4 gap-2">
            {gifts.map((g) => {
              const active = g.id === selectedGift?.id;
              return (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setSelectedGiftId(g.id)}
                  className={`rounded-2xl p-3 text-center border transition-colors ${
                    active
                      ? 'bg-[#8B35F5]/20 border-[#B14AFF] text-white'
                      : 'bg-[#181525] border-white/[0.08] text-[#A5A0B5]'
                  }`}
                >
                  <div className="flex justify-center mb-1.5 text-[#B14AFF]">
                    <GiftGlyph icon={g.icon} className="w-5 h-5" />
                  </div>
                  <p className="text-xs font-semibold truncate">{g.name}</p>
                  <p className="text-[11px] font-mono-num text-[#706B80] mt-0.5">{g.coinPrice}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Message */}
        <div>
          <label
            htmlFor="gift-message"
            className="block text-[11px] font-semibold tracking-wider uppercase text-[#706B80] mb-1.5"
          >
            Add a Message (Optional)
          </label>
          <textarea
            id="gift-message"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            rows={2}
            maxLength={180}
            className="w-full bg-[#181525] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-[#B14AFF]"
          />
        </div>

        {/* Balance Summary */}
        <div className="npost-card rounded-2xl p-4 space-y-2 text-xs tabular-nums">
          <div className="flex items-center justify-between">
            <span className="text-[#A5A0B5]">Your Balance</span>
            <span className="font-mono-num font-semibold text-white">
              {balance.toLocaleString()}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[#A5A0B5]">Gift Cost</span>
            <span className="font-mono-num font-semibold text-[#B14AFF]">
              {selectedGift?.coinPrice ?? 0}
            </span>
          </div>
        </div>

        <button
          type="submit"
          disabled={!selectedGift || !selectedRecipient || sending}
          className="w-full py-3.5 rounded-xl npost-gradient disabled:opacity-40 text-sm font-semibold text-white min-h-[48px]"
        >
          {sending ? 'Sending...' : 'Send'}
        </button>
        <p className="text-center text-xs text-[#706B80]">
          Balance is verified atomically on the server before coins are deducted.
        </p>
      </form>
    </AppShell>
  );
}
