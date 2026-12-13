export interface GiftPurchaseEvaluation {
  ok: boolean;
  shortfall: number;
  newSenderBalance: number;
  newRecipientBalance: number;
  reason?: string;
}

export function evaluateGiftTransfer(params: {
  senderId: string;
  recipientId: string;
  senderBalance: number;
  recipientBalance: number;
  giftPrice: number;
  giftEnabled: boolean;
}): GiftPurchaseEvaluation {
  if (!params.giftEnabled) {
    return {
      ok: false,
      shortfall: 0,
      newSenderBalance: params.senderBalance,
      newRecipientBalance: params.recipientBalance,
      reason: 'This gift is currently unavailable.',
    };
  }
  if (params.senderId === params.recipientId) {
    return {
      ok: false,
      shortfall: 0,
      newSenderBalance: params.senderBalance,
      newRecipientBalance: params.recipientBalance,
      reason: 'You cannot send a gift to yourself.',
    };
  }
  if (params.giftPrice <= 0) {
    return {
      ok: false,
      shortfall: 0,
      newSenderBalance: params.senderBalance,
      newRecipientBalance: params.recipientBalance,
      reason: 'Invalid gift price.',
    };
  }
  if (params.senderBalance < params.giftPrice) {
    return {
      ok: false,
      shortfall: params.giftPrice - params.senderBalance,
      newSenderBalance: params.senderBalance,
      newRecipientBalance: params.recipientBalance,
      reason: 'Insufficient NPost Coins balance.',
    };
  }

  // Recipient receives 80% of gift coin value as appreciation bonus
  const recipientBonus = Math.round(params.giftPrice * 0.8);
  return {
    ok: true,
    shortfall: 0,
    newSenderBalance: params.senderBalance - params.giftPrice,
    newRecipientBalance: params.recipientBalance + recipientBonus,
  };
}

export interface PremiumPlanSpec {
  id: 'WEEKLY' | 'MONTHLY';
  label: string;
  priceStars: number;
  priceIdrLabel: string;
  durationDays: number;
  savingsBadge?: string;
}

export const PREMIUM_PLANS: Record<'WEEKLY' | 'MONTHLY', PremiumPlanSpec> = {
  WEEKLY: {
    id: 'WEEKLY',
    label: 'Weekly',
    priceStars: 50,
    priceIdrLabel: 'Rp13.000 / Week',
    durationDays: 7,
  },
  MONTHLY: {
    id: 'MONTHLY',
    label: 'Monthly',
    priceStars: 160,
    priceIdrLabel: 'Rp50.000 / Month',
    durationDays: 30,
    savingsBadge: 'Save 20%',
  },
};

export function calculatePremiumExpiry(
  currentExpiryIso: string | null,
  plan: 'WEEKLY' | 'MONTHLY',
  now: Date = new Date()
): string {
  const durationMs = PREMIUM_PLANS[plan].durationDays * 86400 * 1000;
  const baseMs =
    currentExpiryIso && new Date(currentExpiryIso).getTime() > now.getTime()
      ? new Date(currentExpiryIso).getTime()
      : now.getTime();
  return new Date(baseMs + durationMs).toISOString();
}
