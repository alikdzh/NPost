import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Flame, Sparkles } from 'lucide-react';
import { useNPostStore } from '../../stores/useNPostStore';

export function ConfirmationSheets() {
  const modal = useNPostStore((s) => s.modal);
  const openModal = useNPostStore((s) => s.openModal);
  const navigate = useNPostStore((s) => s.navigate);
  const toast = useNPostStore((s) => s.toast);
  const [busy, setBusy] = useState(false);

  const close = () => openModal(null);

  return (
    <>
      {toast && (
        <div
          role="status"
          className={`fixed top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl text-xs font-medium shadow-xl border backdrop-blur-md transition-all ${
            toast.tone === 'error'
              ? 'bg-rose-950/90 border-rose-500/40 text-rose-100'
              : toast.tone === 'success'
                ? 'bg-[#211B32]/95 border-[#B14AFF]/50 text-white'
                : 'bg-[#181525]/95 border-white/15 text-white'
          }`}
        >
          {toast.message}
        </div>
      )}

      {modal && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full sm:max-w-sm max-h-[90dvh] overflow-y-auto bg-[#12101C] border-t sm:border border-white/10 rounded-t-3xl sm:rounded-3xl p-6 text-center shadow-2xl">
            <div className="w-10 h-1 bg-white/15 rounded-full mx-auto mb-5 sm:hidden" />

            <div className="w-12 h-12 rounded-2xl mx-auto mb-4 flex items-center justify-center bg-[#211B32] border border-white/10">
              {modal.kind === 'INSUFFICIENT_COINS' ? (
                <AlertTriangle className="w-6 h-6 text-amber-400" />
              ) : modal.kind === 'CONFIRM_LEAVE_GROUP' ? (
                <AlertTriangle className="w-6 h-6 text-rose-400" />
              ) : modal.kind === 'GIFT_SENT' ? (
                <Flame className="w-6 h-6 text-[#B14AFF]" />
              ) : modal.kind === 'CHECKIN_SUCCESS' ? (
                <CheckCircle2 className="w-6 h-6 text-[#B14AFF]" />
              ) : (
                <Sparkles className="w-6 h-6 text-[#B14AFF]" />
              )}
            </div>

            {modal.kind === 'CHECKIN_SUCCESS' && (
              <>
                <h3 className="font-display text-lg font-bold text-white">You’re keeping it alive!</h3>
                <p className="text-sm text-[#A5A0B5] mt-2 leading-relaxed">
                  Day {modal.days} is now part of your story. You earned +{modal.coins} NPost Coins.
                  Your next milestone is {modal.nextMilestone} days.
                </p>
                <div className="mt-6 space-y-2">
                  <button
                    onClick={close}
                    className="w-full py-3 rounded-xl npost-gradient text-sm font-semibold text-white min-h-[44px]"
                  >
                    Done
                  </button>
                </div>
              </>
            )}

            {modal.kind === 'GROUP_READY' && (
              <>
                <h3 className="font-display text-lg font-bold text-white">Your group is ready</h3>
                <p className="text-sm text-[#A5A0B5] mt-2 leading-relaxed">
                  {modal.groupName} is ready to invite members and begin its shared streak.
                </p>
                <div className="mt-6 space-y-2">
                  <button
                    onClick={() => {
                      close();
                      navigate(`/streak/group/${modal.groupId}`);
                    }}
                    className="w-full py-3 rounded-xl npost-gradient text-sm font-semibold text-white min-h-[44px]"
                  >
                    Open group
                  </button>
                  <button
                    onClick={close}
                    className="w-full py-2.5 text-xs text-[#A5A0B5] hover:text-white min-h-[40px]"
                  >
                    Not now
                  </button>
                </div>
              </>
            )}

            {modal.kind === 'GIFT_SENT' && (
              <>
                <h3 className="font-display text-lg font-bold text-white">A little joy, sent</h3>
                <p className="text-sm text-[#A5A0B5] mt-2 leading-relaxed">
                  Your {modal.giftName} gift is on its way to {modal.recipientName}. Your wallet has
                  been updated.
                </p>
                <div className="mt-6 space-y-2">
                  <button
                    onClick={() => {
                      close();
                      navigate('/wallet');
                    }}
                    className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-sm font-semibold text-white min-h-[44px]"
                  >
                    Back to wallet
                  </button>
                  <button
                    onClick={close}
                    className="w-full py-2.5 text-xs text-[#A5A0B5] hover:text-white min-h-[40px]"
                  >
                    Not now
                  </button>
                </div>
              </>
            )}

            {modal.kind === 'POST_LIVE' && (
              <>
                <h3 className="font-display text-lg font-bold text-white">Your moment is live</h3>
                <p className="text-sm text-[#A5A0B5] mt-2 leading-relaxed">
                  Your post has been published and is ready for your circle.
                </p>
                <div className="mt-6 space-y-2">
                  <button
                    onClick={() => {
                      close();
                      navigate(`/post/${modal.postId}`);
                    }}
                    className="w-full py-3 rounded-xl npost-gradient text-sm font-semibold text-white min-h-[44px]"
                  >
                    View post
                  </button>
                  <button
                    onClick={() => {
                      close();
                      navigate('/home');
                    }}
                    className="w-full py-2.5 text-xs text-[#A5A0B5] hover:text-white min-h-[40px]"
                  >
                    Back to feed
                  </button>
                </div>
              </>
            )}

            {modal.kind === 'PREMIUM_SELECTED' && (
              <>
                <h3 className="font-display text-lg font-bold text-white">NPost Premium Active</h3>
                <p className="text-sm text-[#A5A0B5] mt-2 leading-relaxed">
                  Your {modal.plan.toLowerCase()} membership is active until{' '}
                  {new Date(modal.expiresAt).toLocaleDateString()}.
                </p>
                <div className="mt-6 space-y-2">
                  <button
                    onClick={() => {
                      close();
                      navigate('/profile');
                    }}
                    className="w-full py-3 rounded-xl npost-gradient text-sm font-semibold text-white min-h-[44px]"
                  >
                    Continue
                  </button>
                </div>
              </>
            )}

            {modal.kind === 'LEFT_GROUP' && (
              <>
                <h3 className="font-display text-lg font-bold text-white">You’ve left the group</h3>
                <p className="text-sm text-[#A5A0B5] mt-2 leading-relaxed">
                  {modal.groupName} is no longer in your active group list.
                </p>
                <div className="mt-6">
                  <button
                    onClick={() => {
                      close();
                      navigate('/streak');
                    }}
                    className="w-full py-3 rounded-xl npost-gradient text-sm font-semibold text-white min-h-[44px]"
                  >
                    Done
                  </button>
                </div>
              </>
            )}

            {modal.kind === 'INVITE_SENT' && (
              <>
                <h3 className="font-display text-lg font-bold text-white">Invite sent</h3>
                <p className="text-sm text-[#A5A0B5] mt-2 leading-relaxed">
                  Your invite is ready. {modal.recipientName} can accept it from NPost notifications.
                </p>
                <div className="mt-6">
                  <button
                    onClick={close}
                    className="w-full py-3 rounded-xl npost-gradient text-sm font-semibold text-white min-h-[44px]"
                  >
                    Done
                  </button>
                </div>
              </>
            )}

            {modal.kind === 'INSUFFICIENT_COINS' && (
              <>
                <h3 className="font-display text-lg font-bold text-white">Almost there</h3>
                <p className="text-sm text-[#A5A0B5] mt-2 leading-relaxed">
                  This item costs {modal.cost.toLocaleString()} coins. Your current balance is{' '}
                  {modal.shortfall.toLocaleString()} coins short.
                </p>
                <div className="mt-6 space-y-2">
                  <button
                    onClick={() => {
                      close();
                      navigate('/wallet');
                    }}
                    className="w-full py-3 rounded-xl bg-amber-600 hover:bg-amber-500 text-sm font-semibold text-white min-h-[44px]"
                  >
                    Get more coins
                  </button>
                  <button
                    onClick={close}
                    className="w-full py-2.5 text-xs text-[#A5A0B5] hover:text-white min-h-[40px]"
                  >
                    Not now
                  </button>
                </div>
              </>
            )}

            {modal.kind === 'CONFIRM_LEAVE_GROUP' && (
              <>
                <h3 className="font-display text-lg font-bold text-white">Leave this group?</h3>
                <p className="text-sm text-[#A5A0B5] mt-2 leading-relaxed">
                  You’ll stop participating in {modal.groupName}. The shared streak may continue for
                  remaining members.
                </p>
                <div className="mt-6 space-y-2">
                  <button
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await modal.onConfirm();
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="w-full py-3 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-60 text-sm font-semibold text-white min-h-[44px]"
                  >
                    {busy ? 'Leaving...' : 'Leave group'}
                  </button>
                  <button
                    onClick={close}
                    className="w-full py-2.5 text-xs text-[#A5A0B5] hover:text-white min-h-[40px]"
                  >
                    Not now
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
