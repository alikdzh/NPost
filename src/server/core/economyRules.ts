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
  recipientSharePercent?: number;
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

  const shareRatio = Math.max(0, Math.min(100, params.recipientSharePercent ?? 80)) / 100;
  const recipientBonus = Math.round(params.giftPrice * shareRatio);
  return {
    ok: true,
    shortfall: 0,
    newSenderBalance: params.senderBalance - params.giftPrice,
    newRecipientBalance: params.recipientBalance + recipientBonus,
  };
}

export interface StreakFreezePurchaseEvaluation {
  ok: boolean;
  shortfall: number;
  totalCost: number;
  newBalance: number;
  newOwnedCount: number;
  reason?: string;
}

export function evaluateStreakFreezePurchase(params: {
  enabled: boolean;
  balance: number;
  ownedCount: number;
  maxInventory: number;
  priceCoins: number;
  quantity?: number;
}): StreakFreezePurchaseEvaluation {
  const qty = Math.max(1, Math.floor(params.quantity ?? 1));
  const totalCost = Math.max(1, params.priceCoins) * qty;

  if (!params.enabled) {
    return {
      ok: false,
      shortfall: 0,
      totalCost,
      newBalance: params.balance,
      newOwnedCount: params.ownedCount,
      reason: 'Streak Freeze is currently disabled by administrator.',
    };
  }

  if (params.ownedCount + qty > params.maxInventory) {
    return {
      ok: false,
      shortfall: 0,
      totalCost,
      newBalance: params.balance,
      newOwnedCount: params.ownedCount,
      reason: `You already hold the maximum of ${params.maxInventory} Streak Freezes.`,
    };
  }

  if (params.balance < totalCost) {
    return {
      ok: false,
      shortfall: totalCost - params.balance,
      totalCost,
      newBalance: params.balance,
      newOwnedCount: params.ownedCount,
      reason: 'Insufficient NPost Coins balance.',
    };
  }

  return {
    ok: true,
    shortfall: 0,
    totalCost,
    newBalance: params.balance - totalCost,
    newOwnedCount: params.ownedCount + qty,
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
