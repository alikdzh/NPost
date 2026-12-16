/**
 * Computes YYYY-MM-DD in the user's configured IANA timezone.
 * Falls back safely to UTC if timezone string is invalid.
 */
export function getLocalDayKey(date: Date, timeZone: string = 'UTC'): string {
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    return formatter.format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function getPreviousDayKey(dayKey: string): string {
  const [y, m, d] = dayKey.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  utc.setUTCDate(utc.getUTCDate() - 1);
  return utc.toISOString().slice(0, 10);
}

export function computeDayGap(fromDayKey: string, toDayKey: string): number {
  const [fy, fm, fd] = fromDayKey.split('-').map(Number);
  const [ty, tm, td] = toDayKey.split('-').map(Number);
  if (!fy || !fm || !fd || !ty || !tm || !td) return 0;
  const fromUtc = Date.UTC(fy, fm - 1, fd);
  const toUtc = Date.UTC(ty, tm - 1, td);
  return Math.floor((toUtc - fromUtc) / 86_400_000);
}

export interface MissedDayProtectionResult {
  isConsecutive: boolean;
  missedDays: number;
  freezesUsed: number;
  protectedByFreeze: boolean;
}

export function evaluateMissedDayProtection(params: {
  currentDays: number;
  lastCompletedDayKey: string | null;
  frozenUntilDay?: string | null;
  todayDayKey: string;
  availableFreezes: number;
  autoProtect: boolean;
}): MissedDayProtectionResult {
  if (!params.lastCompletedDayKey || params.currentDays <= 0) {
    return {
      isConsecutive: true,
      missedDays: 0,
      freezesUsed: 0,
      protectedByFreeze: false,
    };
  }

  const gap = computeDayGap(params.lastCompletedDayKey, params.todayDayKey);
  if (gap <= 1) {
    return {
      isConsecutive: true,
      missedDays: 0,
      freezesUsed: 0,
      protectedByFreeze: false,
    };
  }

  if (params.frozenUntilDay && computeDayGap(params.frozenUntilDay, params.todayDayKey) <= 1) {
    return {
      isConsecutive: true,
      missedDays: 0,
      freezesUsed: 0,
      protectedByFreeze: true,
    };
  }

  const missedDays = gap - 1;
  const available = Math.max(0, Math.floor(params.availableFreezes));
  if (params.autoProtect && available >= missedDays) {
    return {
      isConsecutive: true,
      missedDays,
      freezesUsed: missedDays,
      protectedByFreeze: true,
    };
  }

  return {
    isConsecutive: false,
    missedDays,
    freezesUsed: 0,
    protectedByFreeze: false,
  };
}

export function evaluateManualStreakFreeze(params: {
  currentDays: number;
  lastCompletedDayKey: string | null;
  frozenUntilDay?: string | null;
  todayDayKey: string;
  availableFreezes: number;
}):
  | {
      ok: true;
      freezesUsed: number;
      nextFrozenUntilDay: string;
      nextLastCompletedDayKey: string | null;
    }
  | { ok: false; reason: string } {
  if (params.currentDays <= 0) {
    return { ok: false, reason: 'Start a streak before applying a Streak Freeze.' };
  }
  if (params.lastCompletedDayKey === params.todayDayKey) {
    return { ok: false, reason: 'Today is already completed — no freeze needed.' };
  }
  if (params.frozenUntilDay && computeDayGap(params.frozenUntilDay, params.todayDayKey) <= 0) {
    return { ok: false, reason: 'This streak is already protected by a Streak Freeze today.' };
  }

  const gap = params.lastCompletedDayKey
    ? computeDayGap(params.lastCompletedDayKey, params.todayDayKey)
    : 1;
  const neededFreezes = gap > 2 ? gap - 1 : 1;
  const available = Math.max(0, Math.floor(params.availableFreezes));

  if (available < neededFreezes) {
    return {
      ok: false,
      reason:
        neededFreezes === 1
          ? 'You have 0 Streak Freezes. Buy one in the Shop first.'
          : `Requires ${neededFreezes} Streak Freezes to cover ${neededFreezes} missed days (you have ${available}).`,
    };
  }

  return {
    ok: true,
    freezesUsed: neededFreezes,
    nextFrozenUntilDay: params.todayDayKey,
    nextLastCompletedDayKey:
      gap >= 2 ? getPreviousDayKey(params.todayDayKey) : params.lastCompletedDayKey,
  };
}

export function getNextMilestone(currentDays: number): { target: number; remaining: number } {
  const milestones = [7, 14, 30, 50, 60, 90, 100, 120, 140, 180, 200, 365, 500, 1000];
  const target = milestones.find((m) => m > currentDays) ?? currentDays + 50;
  return { target, remaining: Math.max(0, target - currentDays) };
}

export interface PairCheckInInput {
  currentDays: number;
  longestDays: number;
  lastCompletedDayKey: string | null;
  frozenUntilDay?: string | null;
  todayDayKey: string;
  userACheckedToday: boolean;
  userBCheckedToday: boolean;
  actorIsA: boolean;
  availableFreezes?: number;
  autoProtect?: boolean;
  dailyCheckinCoins?: number;
  milestoneBonusCoins?: number;
}

export interface PairCheckInResult {
  alreadyCheckedIn: boolean;
  userACheckedToday: boolean;
  userBCheckedToday: boolean;
  streakAdvanced: boolean;
  newCurrentDays: number;
  newLongestDays: number;
  newLastCompletedDayKey: string | null;
  coinsAwarded: number;
  milestoneUnlocked: number | null;
  freezesUsed: number;
  protectedByFreeze: boolean;
}

export function evaluatePairCheckIn(input: PairCheckInInput): PairCheckInResult {
  const alreadyCheckedIn = input.actorIsA ? input.userACheckedToday : input.userBCheckedToday;
  if (alreadyCheckedIn) {
    return {
      alreadyCheckedIn: true,
      userACheckedToday: input.userACheckedToday,
      userBCheckedToday: input.userBCheckedToday,
      streakAdvanced: false,
      newCurrentDays: input.currentDays,
      newLongestDays: input.longestDays,
      newLastCompletedDayKey: input.lastCompletedDayKey,
      coinsAwarded: 0,
      milestoneUnlocked: null,
      freezesUsed: 0,
      protectedByFreeze: false,
    };
  }

  const nextA = input.actorIsA ? true : input.userACheckedToday;
  const nextB = input.actorIsA ? input.userBCheckedToday : true;
  const bothChecked = nextA && nextB;

  const baseDailyCoins = Math.max(0, input.dailyCheckinCoins ?? 20);
  const milestoneBonus = Math.max(0, input.milestoneBonusCoins ?? 250);

  let newCurrentDays = input.currentDays;
  let newLongestDays = input.longestDays;
  let newLastCompletedDayKey = input.lastCompletedDayKey;
  let streakAdvanced = false;
  let coinsAwarded = baseDailyCoins;
  let milestoneUnlocked: number | null = null;
  let freezesUsed = 0;
  let protectedByFreeze = false;

  if (bothChecked && input.lastCompletedDayKey !== input.todayDayKey) {
    const protection = evaluateMissedDayProtection({
      currentDays: input.currentDays,
      lastCompletedDayKey: input.lastCompletedDayKey,
      frozenUntilDay: input.frozenUntilDay,
      todayDayKey: input.todayDayKey,
      availableFreezes: input.availableFreezes ?? 0,
      autoProtect: input.autoProtect ?? true,
    });
    freezesUsed = protection.freezesUsed;
    protectedByFreeze = protection.protectedByFreeze;

    newCurrentDays = protection.isConsecutive ? input.currentDays + 1 : 1;
    newLongestDays = Math.max(input.longestDays, newCurrentDays);
    newLastCompletedDayKey = input.todayDayKey;
    streakAdvanced = true;

    const milestoneTargets = [7, 14, 30, 50, 60, 90, 100, 120, 140, 180, 365];
    if (milestoneTargets.includes(newCurrentDays)) {
      milestoneUnlocked = newCurrentDays;
      coinsAwarded += milestoneBonus;
    }
  }

  return {
    alreadyCheckedIn: false,
    userACheckedToday: nextA,
    userBCheckedToday: nextB,
    streakAdvanced,
    newCurrentDays,
    newLongestDays,
    newLastCompletedDayKey,
    coinsAwarded,
    milestoneUnlocked,
    freezesUsed,
    protectedByFreeze,
  };
}

export interface GroupCheckInInput {
  currentDays: number;
  lastCompletedDayKey: string | null;
  frozenUntilDay?: string | null;
  todayDayKey: string;
  checkedMembersTodayCount: number;
  minMembersPerDay: number;
  actorAlreadyCheckedToday: boolean;
  availableFreezes?: number;
  autoProtect?: boolean;
  dailyCheckinCoins?: number;
}

export interface GroupCheckInResult {
  alreadyCheckedIn: boolean;
  newCheckedCount: number;
  streakAdvanced: boolean;
  newCurrentDays: number;
  newLastCompletedDayKey: string | null;
  coinsAwarded: number;
  freezesUsed: number;
  protectedByFreeze: boolean;
}

export function evaluateGroupCheckIn(input: GroupCheckInInput): GroupCheckInResult {
  if (input.actorAlreadyCheckedToday) {
    return {
      alreadyCheckedIn: true,
      newCheckedCount: input.checkedMembersTodayCount,
      streakAdvanced: false,
      newCurrentDays: input.currentDays,
      newLastCompletedDayKey: input.lastCompletedDayKey,
      coinsAwarded: 0,
      freezesUsed: 0,
      protectedByFreeze: false,
    };
  }

  const baseDailyCoins = Math.max(0, input.dailyCheckinCoins ?? 20);
  const newCheckedCount = input.checkedMembersTodayCount + 1;
  let newCurrentDays = input.currentDays;
  let newLastCompletedDayKey = input.lastCompletedDayKey;
  let streakAdvanced = false;
  let freezesUsed = 0;
  let protectedByFreeze = false;

  if (
    newCheckedCount >= input.minMembersPerDay &&
    input.lastCompletedDayKey !== input.todayDayKey
  ) {
    const protection = evaluateMissedDayProtection({
      currentDays: input.currentDays,
      lastCompletedDayKey: input.lastCompletedDayKey,
      frozenUntilDay: input.frozenUntilDay,
      todayDayKey: input.todayDayKey,
      availableFreezes: input.availableFreezes ?? 0,
      autoProtect: input.autoProtect ?? true,
    });
    freezesUsed = protection.freezesUsed;
    protectedByFreeze = protection.protectedByFreeze;

    newCurrentDays = protection.isConsecutive ? input.currentDays + 1 : 1;
    newLastCompletedDayKey = input.todayDayKey;
    streakAdvanced = true;
  }

  return {
    alreadyCheckedIn: false,
    newCheckedCount,
    streakAdvanced,
    newCurrentDays,
    newLastCompletedDayKey,
    coinsAwarded: baseDailyCoins,
    freezesUsed,
    protectedByFreeze,
  };
}

export function computeAdminStreakSync(params: {
  requestedCurrentDays: number;
  requestedLongestDays?: number;
  existingLongestDays?: number;
  markCompletedToday: boolean;
  todayDayKey: string;
  userACurrentStreak: number;
  userALongestStreak: number;
  userBCurrentStreak: number;
  userBLongestStreak: number;
}): {
  currentDays: number;
  longestDays: number;
  lastCompletedDay: string;
  userANextCurrent: number;
  userANextLongest: number;
  userBNextCurrent: number;
  userBNextLongest: number;
} {
  const currentDays = Math.max(0, Math.min(10000, Math.floor(params.requestedCurrentDays)));
  const longestDays = Math.max(
    currentDays,
    params.existingLongestDays ?? 0,
    params.requestedLongestDays ?? 0
  );
  const lastCompletedDay = params.markCompletedToday
    ? params.todayDayKey
    : getPreviousDayKey(params.todayDayKey);

  return {
    currentDays,
    longestDays,
    lastCompletedDay,
    userANextCurrent: Math.max(params.userACurrentStreak, currentDays),
    userANextLongest: Math.max(params.userALongestStreak, longestDays),
    userBNextCurrent: Math.max(params.userBCurrentStreak, currentDays),
    userBNextLongest: Math.max(params.userBLongestStreak, longestDays),
  };
}

export function isValidReminderTime(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value.trim());
}

export function isValidIanaTimeZone(timeZone: string): boolean {
  const trimmed = timeZone.trim();
  if (!trimmed) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

export function getLocalClockParts(
  date: Date,
  timeZone: string = 'UTC'
): { dayKey: string; hhmm: string; minutesSinceMidnight: number } {
  const safeZone = isValidIanaTimeZone(timeZone) ? timeZone : 'UTC';
  const dayKey = getLocalDayKey(date, safeZone);
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: safeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const rawHour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
    const rawMinute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    const hour = rawHour === 24 ? 0 : rawHour;
    const minute = Number.isFinite(rawMinute) ? rawMinute : 0;
    const hhmm = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    return {
      dayKey,
      hhmm,
      minutesSinceMidnight: hour * 60 + minute,
    };
  } catch {
    const hour = date.getUTCHours();
    const minute = date.getUTCMinutes();
    return {
      dayKey,
      hhmm: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
      minutesSinceMidnight: hour * 60 + minute,
    };
  }
}

export function computeTimeRemainingBeforeMidnight(
  date: Date,
  timeZone: string = 'UTC'
): {
  minutesRemaining: number;
  hoursRemaining: number;
  remainderMinutes: number;
  labelEn: string;
  labelId: string;
} {
  const clock = getLocalClockParts(date, timeZone || 'UTC');
  const minutesRemaining = Math.max(1, 24 * 60 - clock.minutesSinceMidnight);
  const hoursRemaining = Math.floor(minutesRemaining / 60);
  const remainderMinutes = minutesRemaining % 60;

  let labelEn: string;
  let labelId: string;
  if (hoursRemaining > 0 && remainderMinutes > 0) {
    labelEn = `${hoursRemaining}h ${remainderMinutes}m`;
    labelId = `${hoursRemaining} jam ${remainderMinutes} menit`;
  } else if (hoursRemaining > 0) {
    labelEn = `${hoursRemaining} hour${hoursRemaining === 1 ? '' : 's'}`;
    labelId = `${hoursRemaining} jam`;
  } else {
    labelEn = `${remainderMinutes} minute${remainderMinutes === 1 ? '' : 's'}`;
    labelId = `${remainderMinutes} menit`;
  }

  return {
    minutesRemaining,
    hoursRemaining,
    remainderMinutes,
    labelEn,
    labelId,
  };
}

export interface StreakReminderStageEvaluation {
  stage: 'NONE' | 'DAILY' | 'MIDNIGHT_URGENT';
  dayKey: string;
  localHhmm: string;
  minutesRemaining: number;
  timeRemainingLabelEn: string;
  timeRemainingLabelId: string;
}

export const PRE_MIDNIGHT_URGENT_START_MINUTES = 23 * 60; // 23:00 local time
const LATE_DAILY_REMINDER_CUTOFF_MINUTES = 22 * 60 + 45; // Avoid double-ping if user picked >= 22:45

export function evaluateStreakReminderStages(params: {
  now: Date;
  timeZone: string;
  reminderEnabled: boolean;
  reminderTime: string;
  notificationsStreaks?: boolean;
  lastReminderDayKey?: string | null;
  lastMidnightWarningDayKey?: string | null;
  pendingStreaksCount: number;
}): StreakReminderStageEvaluation {
  const tz = params.timeZone || 'UTC';
  const clock = getLocalClockParts(params.now, tz);
  const remaining = computeTimeRemainingBeforeMidnight(params.now, tz);

  if (
    !params.reminderEnabled ||
    params.notificationsStreaks === false ||
    params.pendingStreaksCount <= 0
  ) {
    return {
      stage: 'NONE',
      dayKey: clock.dayKey,
      localHhmm: clock.hhmm,
      minutesRemaining: remaining.minutesRemaining,
      timeRemainingLabelEn: remaining.labelEn,
      timeRemainingLabelId: remaining.labelId,
    };
  }

  const normalizedTime = isValidReminderTime(params.reminderTime)
    ? params.reminderTime.trim()
    : '20:00';
  const [targetH, targetM] = normalizedTime.split(':').map(Number);
  const targetMinutes = targetH * 60 + targetM;

  // Stage 2: Final hour before midnight (23:00–23:59 local time) last-chance alert
  if (
    clock.minutesSinceMidnight >= PRE_MIDNIGHT_URGENT_START_MINUTES &&
    params.lastMidnightWarningDayKey !== clock.dayKey
  ) {
    const alreadyGotLateDailyToday =
      params.lastReminderDayKey === clock.dayKey &&
      targetMinutes >= LATE_DAILY_REMINDER_CUTOFF_MINUTES;
    if (!alreadyGotLateDailyToday) {
      return {
        stage: 'MIDNIGHT_URGENT',
        dayKey: clock.dayKey,
        localHhmm: clock.hhmm,
        minutesRemaining: remaining.minutesRemaining,
        timeRemainingLabelEn: remaining.labelEn,
        timeRemainingLabelId: remaining.labelId,
      };
    }
  }

  // Stage 1: User-configured daily push reminder time (e.g. 20:00)
  if (
    params.lastReminderDayKey !== clock.dayKey &&
    clock.minutesSinceMidnight >= targetMinutes
  ) {
    return {
      stage: 'DAILY',
      dayKey: clock.dayKey,
      localHhmm: clock.hhmm,
      minutesRemaining: remaining.minutesRemaining,
      timeRemainingLabelEn: remaining.labelEn,
      timeRemainingLabelId: remaining.labelId,
    };
  }

  return {
    stage: 'NONE',
    dayKey: clock.dayKey,
    localHhmm: clock.hhmm,
    minutesRemaining: remaining.minutesRemaining,
    timeRemainingLabelEn: remaining.labelEn,
    timeRemainingLabelId: remaining.labelId,
  };
}

export function shouldSendDailyStreakReminder(params: {
  now: Date;
  timeZone: string;
  reminderEnabled: boolean;
  reminderTime: string;
  notificationsStreaks?: boolean;
  lastReminderDayKey?: string | null;
  pendingStreaksCount: number;
}): { shouldSend: boolean; dayKey: string; localHhmm: string } {
  const clock = getLocalClockParts(params.now, params.timeZone || 'UTC');
  if (
    !params.reminderEnabled ||
    params.notificationsStreaks === false ||
    params.pendingStreaksCount <= 0
  ) {
    return { shouldSend: false, dayKey: clock.dayKey, localHhmm: clock.hhmm };
  }

  if (params.lastReminderDayKey === clock.dayKey) {
    return { shouldSend: false, dayKey: clock.dayKey, localHhmm: clock.hhmm };
  }

  const normalizedTime = isValidReminderTime(params.reminderTime)
    ? params.reminderTime.trim()
    : '20:00';
  const [targetH, targetM] = normalizedTime.split(':').map(Number);
  const targetMinutes = targetH * 60 + targetM;

  return {
    shouldSend: clock.minutesSinceMidnight >= targetMinutes,
    dayKey: clock.dayKey,
    localHhmm: clock.hhmm,
  };
}

