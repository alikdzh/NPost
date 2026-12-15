import { useCallback, useEffect, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Coins, Flame, Gift, Plus, Snowflake, Sparkles } from 'lucide-react';
import type { WalletSummaryDTO } from '../shared/types';
import { apiFetch, getTelegramWebApp } from '../lib/api';
import { useNPostStore } from '../stores/useNPostStore';
import { AppShell } from '../components/layout/AppShell';

export function WalletScreen() {
  const { navigate, showToast } = useNPostStore();
  const [wallet, setWallet] = useState<WalletSummaryDTO | null>(null);
  const [topUpOpen, setTopUpOpen] = useState(false);
  const [creatingInvoice, setCreatingInvoice] = useState<string | null>(null);

  const loadWallet = useCallback(async () => {
    const res = await apiFetch<WalletSummaryDTO>('/api/v1/wallet');
    setWallet(res);
  }, []);

  useEffect(() => {
    loadWallet();
  }, [loadWallet]);

  const handleStarsTopUp = async (packageCode: 'COINS_500' | 'COINS_1200' | 'COINS_3000') => {
    setCreatingInvoice(packageCode);
    try {
      const res = await apiFetch<{ configured: boolean; invoiceLink?: string }>(
        '/api/v1/coins/create-stars-invoice',
        {
          method: 'POST',
          body: JSON.stringify({ packageCode }),
        }
      );
      if (res.invoiceLink) {
        const tg = getTelegramWebApp();
        if (tg?.openInvoice) {
          tg.openInvoice(res.invoiceLink, (status) => {
            if (status === 'paid') {
              loadWallet();
              showToast('Telegram Stars top-up verified!', 'success');
            }
          });
        } else {
          showToast('Telegram Stars invoice link generated.', 'success');
        }
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Telegram Stars billing is not configured.',
        'error'
      );
    } finally {
      setCreatingInvoice(null);
    }
  };

  return (
    <AppShell title="Wallet" showBack>
      {!wallet ? (
        <div className="p-6 text-sm text-[#A5A0B5]">Loading wallet...</div>
      ) : (
        <div className="p-4 space-y-5 max-w-lg mx-auto">
          {/* Balance Card matching PDF Wallet */}
          <div className="npost-card rounded-3xl p-6 text-center space-y-4 bg-gradient-to-b from-[#211B32] to-[#181525]">
            <p className="text-[11px] font-semibold tracking-widest uppercase text-[#A5A0B5]">
              Available Balance
            </p>
            <div className="flex items-center justify-center gap-2.5">
              <Sparkles className="w-6 h-6 text-[#B14AFF]" />
              <span className="font-display text-4xl font-bold text-white tabular-nums">
                {wallet.balance.toLocaleString()}
              </span>
            </div>
            <p className="text-[11px] font-semibold tracking-widest uppercase text-[#706B80]">
              NPost Coins
            </p>

            <div className="grid grid-cols-2 gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setTopUpOpen(true)}
                className="py-3 rounded-xl npost-gradient text-xs font-semibold text-white flex items-center justify-center gap-1.5 min-h-[44px]"
              >
                <Plus className="w-4 h-4" />
                <span>Top up</span>
              </button>
              <button
                type="button"
                onClick={() => navigate('/shop')}
                className="py-3 rounded-xl bg-[#12101C] border border-white/10 text-xs font-semibold text-white flex items-center justify-center gap-1.5 min-h-[44px] hover:bg-white/5"
              >
                <Gift className="w-4 h-4 text-[#B14AFF]" />
                <span>Send a gift</span>
              </button>
            </div>
          </div>

          {/* Earned / Spent / Freezes */}
          <div className="grid grid-cols-3 gap-2.5">
            <div className="npost-card rounded-2xl p-3.5">
              <p className="text-[10px] font-semibold tracking-wider uppercase text-[#706B80]">
                Total Earned
              </p>
              <p className="font-display text-lg font-bold text-white mt-1 tabular-nums">
                {wallet.totalEarned.toLocaleString()}
              </p>
            </div>
            <div className="npost-card rounded-2xl p-3.5">
              <p className="text-[10px] font-semibold tracking-wider uppercase text-[#706B80]">
                Total Spent
              </p>
              <p className="font-display text-lg font-bold text-white mt-1 tabular-nums">
                {wallet.totalSpent.toLocaleString()}
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigate('/shop')}
              className="npost-card rounded-2xl p-3.5 text-left hover:border-sky-400/40 transition-colors"
            >
              <p className="text-[10px] font-semibold tracking-wider uppercase text-sky-300">
                Freezes
              </p>
              <p className="font-display text-lg font-bold text-white mt-1 tabular-nums flex items-center gap-1.5">
                <Snowflake className="w-4 h-4 text-sky-300" />
                <span>{wallet.streakFreezeCount ?? 0}</span>
              </p>
            </button>
          </div>

          {/* Rewards & Activity Ledger */}
          <div className="space-y-2.5">
            <h2 className="text-[11px] font-semibold tracking-wider uppercase text-[#706B80]">
              Rewards & Activity
            </h2>
            <div className="npost-card rounded-2xl divide-y divide-white/[0.06]">
              {wallet.transactions.map((tx) => {
                const positive = tx.amount > 0;
                return (
                  <div key={tx.id} className="px-4 py-3.5 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                          positive
                            ? 'bg-[#8B35F5]/15 text-[#B14AFF]'
                            : 'bg-white/5 text-[#A5A0B5]'
                        }`}
                      >
                        {tx.type === 'DAILY_CHECKIN' ? (
                          <Flame className="w-4 h-4" />
                        ) : tx.type === 'SHOP_PURCHASE' || tx.type === 'STREAK_FREEZE' ? (
                          <Snowflake className="w-4 h-4 text-sky-300" />
                        ) : positive ? (
                          <ArrowDownLeft className="w-4 h-4" />
                        ) : (
                          <ArrowUpRight className="w-4 h-4" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-white truncate">{tx.title}</p>
                        <p className="text-xs text-[#706B80] truncate">{tx.subtitle}</p>
                      </div>
                    </div>
                    <span
                      className={`font-mono-num text-xs font-semibold shrink-0 ${
                        positive ? 'text-emerald-400' : 'text-[#A5A0B5]'
                      }`}
                    >
                      {positive ? `+${tx.amount}` : tx.amount} Coins
                    </span>
                  </div>
                );
              })}
            </div>
            <p className="text-[11px] text-center text-[#706B80]">
              Transactions are recorded securely in your immutable account ledger.
            </p>
          </div>
        </div>
      )}

      {/* Top Up via Telegram Stars Modal */}
      {topUpOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div className="w-full sm:max-w-md max-h-[90dvh] overflow-y-auto bg-[#12101C] border border-white/10 rounded-t-3xl sm:rounded-3xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-white">Top up NPost Coins</h3>
              <button
                type="button"
                onClick={() => setTopUpOpen(false)}
                className="text-xs text-[#A5A0B5] hover:text-white"
              >
                Close
              </button>
            </div>
            <p className="text-xs text-[#A5A0B5]">
              Select a Telegram Stars package. Balances update only after server-verified Stars
              settlement.
            </p>
            <div className="space-y-2.5">
              {(
                [
                  { code: 'COINS_500', coins: 500, stars: 50 },
                  { code: 'COINS_1200', coins: 1200, stars: 100 },
                  { code: 'COINS_3000', coins: 3000, stars: 220 },
                ] as const
              ).map((pkg) => (
                <button
                  key={pkg.code}
                  type="button"
                  disabled={creatingInvoice === pkg.code}
                  onClick={() => handleStarsTopUp(pkg.code)}
                  className="w-full npost-card rounded-2xl p-4 flex items-center justify-between hover:border-[#B14AFF]/40 text-left"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-xl bg-[#8B35F5]/20 flex items-center justify-center text-[#B14AFF]">
                      <Coins className="w-4 h-4" />
                    </div>
                    <div>
                      <p className="text-sm font-semibold text-white tabular-nums">
                        {pkg.coins.toLocaleString()} NPost Coins
                      </p>
                      <p className="text-xs text-[#706B80]">Telegram Stars checkout</p>
                    </div>
                  </div>
                  <span className="px-3 py-1.5 rounded-xl npost-gradient text-xs font-semibold text-white tabular-nums">
                    {creatingInvoice === pkg.code ? '...' : `${pkg.stars} Stars`}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
