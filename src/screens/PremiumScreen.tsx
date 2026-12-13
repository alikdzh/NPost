import { useEffect, useState } from 'react';
import { Check, Crown } from 'lucide-react';
import type { PremiumStatusDTO } from '../shared/types';
import { apiFetch } from '../lib/api';
import { useNPostStore } from '../stores/useNPostStore';
import { AppShell } from '../components/layout/AppShell';

const BENEFITS = [
  'Premium verification badge',
  'Exclusive profile accents',
  'Extra profile showcase slots',
  'Premium gift collection',
  'Priority creator tools',
];

export function PremiumScreen() {
  const { openModal, refreshUser, showToast } = useNPostStore();
  const [status, setStatus] = useState<PremiumStatusDTO | null>(null);
  const [plan, setPlan] = useState<'WEEKLY' | 'MONTHLY'>('MONTHLY');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    apiFetch<{ status: PremiumStatusDTO }>('/api/v1/premium').then((res) => setStatus(res.status));
  }, []);

  const handleSubscribe = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const res = await apiFetch<{ plan: 'WEEKLY' | 'MONTHLY'; expiresAt: string }>(
        '/api/v1/premium/subscribe',
        {
          method: 'POST',
          body: JSON.stringify({ plan, paymentMethod: 'COINS' }),
        }
      );
      await refreshUser();
      setStatus({
        isActive: true,
        plan: res.plan,
        expiresAt: res.expiresAt,
        autoRenew: true,
        accentTheme: 'VIOLET_PRISM',
      });
      openModal({ kind: 'PREMIUM_SELECTED', plan: res.plan, expiresAt: res.expiresAt });
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Subscription failed.', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AppShell title="NPost Premium" showBack>
      <div className="p-4 space-y-5 max-w-lg mx-auto">
        {/* Hero */}
        <div className="npost-card rounded-3xl p-6 bg-gradient-to-br from-[#2A154B] via-[#181525] to-[#12101C] space-y-2">
          <div className="flex items-center gap-2 text-[#B14AFF]">
            <Crown className="w-5 h-5" />
            <span className="text-[11px] font-semibold tracking-widest uppercase">Membership</span>
          </div>
          <h2 className="font-display text-2xl font-bold text-white">NPost Premium</h2>
          <p className="text-sm text-[#A5A0B5]">
            Stand out. Stay connected. Premium verification badge included.
          </p>
          {status?.isActive && status.expiresAt && (
            <p className="text-xs text-emerald-400 font-medium pt-1">
              Active ({status.plan}) until {new Date(status.expiresAt).toLocaleDateString()}
            </p>
          )}
        </div>

        {/* Benefits */}
        <div className="npost-card rounded-2xl p-4 space-y-3">
          <p className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
            Premium Includes
          </p>
          <ul className="space-y-2.5">
            {BENEFITS.map((b) => (
              <li key={b} className="flex items-center gap-2.5 text-sm text-white">
                <span className="w-5 h-5 rounded-full bg-[#8B35F5]/20 text-[#B14AFF] flex items-center justify-center shrink-0">
                  <Check className="w-3 h-3" />
                </span>
                <span>{b}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Plan Selector */}
        <div className="space-y-2">
          <p className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
            Choose Your Plan
          </p>
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setPlan('WEEKLY')}
              className={`rounded-2xl p-4 text-left border transition-colors ${
                plan === 'WEEKLY'
                  ? 'bg-[#8B35F5]/20 border-[#B14AFF]'
                  : 'bg-[#181525] border-white/[0.08]'
              }`}
            >
              <p className="text-sm font-semibold text-white">Weekly</p>
              <p className="text-xs text-[#A5A0B5] mt-1 font-mono-num">400 Coins / Week</p>
            </button>

            <button
              type="button"
              onClick={() => setPlan('MONTHLY')}
              className={`rounded-2xl p-4 text-left border transition-colors ${
                plan === 'MONTHLY'
                  ? 'bg-[#8B35F5]/20 border-[#B14AFF]'
                  : 'bg-[#181525] border-white/[0.08]'
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <p className="text-sm font-semibold text-white">Monthly</p>
                <span className="text-[10px] font-semibold text-[#B14AFF]">Save 20%</span>
              </div>
              <p className="text-xs text-[#A5A0B5] mt-1 font-mono-num">1,200 Coins / Mo</p>
            </button>
          </div>
        </div>

        <button
          type="button"
          disabled={submitting}
          onClick={handleSubscribe}
          className="w-full py-3.5 rounded-xl npost-gradient disabled:opacity-40 text-sm font-semibold text-white min-h-[48px]"
        >
          {submitting ? 'Activating...' : status?.isActive ? 'Extend Subscription' : 'Continue Subscription'}
        </button>
      </div>
    </AppShell>
  );
}
