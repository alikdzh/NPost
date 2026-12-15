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

export function getNextMilestone(currentDays: number): { target: number; remaining: number } {
  const milestones = [7, 14, 30, 50, 60, 90, 100, 120, 140, 180, 200, 365, 500, 1000];
  const target = milestones.find((m) => m > currentDays) ?? currentDays + 50;
  return { target, remaining: Math.max(0, target - currentDays) };
}

export interface PairCheckInInput {
  currentDays: number;
  longestDays: number;
  lastCompletedDayKey: string | null;
  todayDayKey: string;
  userACheckedToday: boolean;
  userBCheckedToday: boolean;
  actorIsA: boolean;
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
    };
  }

  const nextA = input.actorIsA ? true : input.userACheckedToday;
  const nextB = input.actorIsA ? input.userBCheckedToday : true;
  const bothChecked = nextA && nextB;

  let newCurrentDays = input.currentDays;
  let newLongestDays = input.longestDays;
  let newLastCompletedDayKey = input.lastCompletedDayKey;
  let streakAdvanced = false;
  let coinsAwarded = 20; // base daily check-in reward
  let milestoneUnlocked: number | null = null;

  if (bothChecked && input.lastCompletedDayKey !== input.todayDayKey) {
    const yesterday = getPreviousDayKey(input.todayDayKey);
    const isConsecutive =
      input.lastCompletedDayKey === yesterday || input.lastCompletedDayKey === null;
    newCurrentDays = isConsecutive ? input.currentDays + 1 : 1;
    newLongestDays = Math.max(input.longestDays, newCurrentDays);
    newLastCompletedDayKey = input.todayDayKey;
    streakAdvanced = true;

    const milestoneTargets = [7, 14, 30, 50, 60, 90, 100, 120, 140, 180, 365];
    if (milestoneTargets.includes(newCurrentDays)) {
      milestoneUnlocked = newCurrentDays;
      coinsAwarded += 250;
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
  };
}

export interface GroupCheckInInput {
  currentDays: number;
  lastCompletedDayKey: string | null;
  todayDayKey: string;
  checkedMembersTodayCount: number;
  minMembersPerDay: number;
  actorAlreadyCheckedToday: boolean;
}

export interface GroupCheckInResult {
  alreadyCheckedIn: boolean;
  newCheckedCount: number;
  streakAdvanced: boolean;
  newCurrentDays: number;
  newLastCompletedDayKey: string | null;
  coinsAwarded: number;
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
    };
  }

  const newCheckedCount = input.checkedMembersTodayCount + 1;
  let newCurrentDays = input.currentDays;
  let newLastCompletedDayKey = input.lastCompletedDayKey;
  let streakAdvanced = false;

  if (
    newCheckedCount >= input.minMembersPerDay &&
    input.lastCompletedDayKey !== input.todayDayKey
  ) {
    const yesterday = getPreviousDayKey(input.todayDayKey);
    const isConsecutive =
      input.lastCompletedDayKey === yesterday || input.lastCompletedDayKey === null;
    newCurrentDays = isConsecutive ? input.currentDays + 1 : 1;
    newLastCompletedDayKey = input.todayDayKey;
    streakAdvanced = true;
  }

  return {
    alreadyCheckedIn: false,
    newCheckedCount,
    streakAdvanced,
    newCurrentDays,
    newLastCompletedDayKey,
    coinsAwarded: 20,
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

