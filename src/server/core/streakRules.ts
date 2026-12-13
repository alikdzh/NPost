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
