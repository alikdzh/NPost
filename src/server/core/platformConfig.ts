import { getCollections } from '../db/database';
import { cacheDel, cacheGetOrSet } from './cache';
import { parseTelegramIdAllowlist } from './rbac';
import { isValidReminderTime } from './streakRules';

export type ConfigCategory = 'ECONOMY' | 'STREAKS' | 'SOCIAL' | 'PLATFORM';
export type ConfigValueType = 'number' | 'boolean' | 'string';

export interface PlatformConfigSnapshot {
  starter_coins: number;
  daily_checkin_reward_coins: number;
  milestone_bonus_coins: number;
  gift_recipient_share_percent: number;
  coin_pack_500_stars: number;
  coin_pack_1200_stars: number;
  coin_pack_3000_stars: number;
  streak_freeze_enabled: boolean;
  streak_freeze_price_coins: number;
  streak_freeze_max_inventory: number;
  streak_freeze_auto_protect: boolean;
  default_streak_reminder_time: string;
  allow_anonymous_posts: boolean;
  max_post_length: number;
  bot_username: string;
  allow_public_registration: boolean;
  maintenance_mode: boolean;
}

export type PlatformConfigKey = keyof PlatformConfigSnapshot;

export interface ConfigFieldDefinition<K extends PlatformConfigKey = PlatformConfigKey> {
  key: K;
  label: string;
  description: string;
  category: ConfigCategory;
  valueType: ConfigValueType;
  defaultValue: PlatformConfigSnapshot[K];
  min?: number;
  max?: number;
  unit?: string;
}

export const CONFIG_DEFINITIONS: ReadonlyArray<ConfigFieldDefinition> = [
  {
    key: 'starter_coins',
    label: 'Starter Coins on Signup',
    description: 'Initial NPost Coins credited to a newly created user wallet.',
    category: 'ECONOMY',
    valueType: 'number',
    defaultValue: 5,
    min: 0,
    max: 100000,
    unit: 'coins',
  },
  {
    key: 'daily_checkin_reward_coins',
    label: 'Daily Check-In Reward',
    description: 'Base NPost Coins rewarded each time a user completes a daily streak check-in.',
    category: 'ECONOMY',
    valueType: 'number',
    defaultValue: 20,
    min: 0,
    max: 10000,
    unit: 'coins',
  },
  {
    key: 'milestone_bonus_coins',
    label: 'Milestone Bonus Coins',
    description: 'Extra coins granted when unlocking a 7, 14, 30, or higher day milestone.',
    category: 'ECONOMY',
    valueType: 'number',
    defaultValue: 250,
    min: 0,
    max: 50000,
    unit: 'coins',
  },
  {
    key: 'gift_recipient_share_percent',
    label: 'Gift Recipient Share',
    description: 'Percentage of a gift coin price credited directly to the gift recipient.',
    category: 'ECONOMY',
    valueType: 'number',
    defaultValue: 80,
    min: 0,
    max: 100,
    unit: '%',
  },
  {
    key: 'coin_pack_500_stars',
    label: '500 Coins Pack (Stars)',
    description: 'Telegram Stars price for purchasing the 500 NPost Coins bundle.',
    category: 'ECONOMY',
    valueType: 'number',
    defaultValue: 50,
    min: 1,
    max: 10000,
    unit: 'Stars',
  },
  {
    key: 'coin_pack_1200_stars',
    label: '1,200 Coins Pack (Stars)',
    description: 'Telegram Stars price for purchasing the 1,200 NPost Coins bundle.',
    category: 'ECONOMY',
    valueType: 'number',
    defaultValue: 100,
    min: 1,
    max: 25000,
    unit: 'Stars',
  },
  {
    key: 'coin_pack_3000_stars',
    label: '3,000 Coins Pack (Stars)',
    description: 'Telegram Stars price for purchasing the 3,000 NPost Coins bundle.',
    category: 'ECONOMY',
    valueType: 'number',
    defaultValue: 220,
    min: 1,
    max: 50000,
    unit: 'Stars',
  },
  {
    key: 'streak_freeze_enabled',
    label: 'Enable Streak Freeze Shop',
    description: 'Allow users to purchase Streak Freezes in the Shop to safeguard active streaks.',
    category: 'STREAKS',
    valueType: 'boolean',
    defaultValue: true,
  },
  {
    key: 'streak_freeze_price_coins',
    label: 'Streak Freeze Price',
    description: 'NPost Coin cost required to purchase one Streak Freeze item.',
    category: 'STREAKS',
    valueType: 'number',
    defaultValue: 150,
    min: 1,
    max: 50000,
    unit: 'coins',
  },
  {
    key: 'streak_freeze_max_inventory',
    label: 'Max Streak Freeze Inventory',
    description: 'Maximum unused Streak Freezes a single user can store in their inventory.',
    category: 'STREAKS',
    valueType: 'number',
    defaultValue: 5,
    min: 1,
    max: 50,
    unit: 'freezes',
  },
  {
    key: 'streak_freeze_auto_protect',
    label: 'Auto-Protect Missed Days',
    description: 'Automatically spend Streak Freezes to cover missed days when checking in late.',
    category: 'STREAKS',
    valueType: 'boolean',
    defaultValue: true,
  },
  {
    key: 'default_streak_reminder_time',
    label: 'Default Reminder Time',
    description: 'Default 24-hour HH:MM daily reminder time configured for new accounts.',
    category: 'STREAKS',
    valueType: 'string',
    defaultValue: '20:00',
    unit: 'HH:MM',
  },
  {
    key: 'allow_anonymous_posts',
    label: 'Allow Anonymous Posting',
    description: 'Allow members to hide their public profile when publishing posts (visible to admins).',
    category: 'SOCIAL',
    valueType: 'boolean',
    defaultValue: true,
  },
  {
    key: 'max_post_length',
    label: 'Max Post Character Length',
    description: 'Maximum number of characters permitted in a single post.',
    category: 'SOCIAL',
    valueType: 'number',
    defaultValue: 300,
    min: 40,
    max: 2000,
    unit: 'chars',
  },
  {
    key: 'bot_username',
    label: 'Telegram Bot Username',
    description: 'Public Telegram bot username without leading @ for deep links and Mini App buttons.',
    category: 'PLATFORM',
    valueType: 'string',
    defaultValue: 'NPostOfficialBot',
  },
  {
    key: 'allow_public_registration',
    label: 'Allow Public Registration',
    description: 'Allow new Telegram users to sign up automatically. Staff allowlists can still enter.',
    category: 'PLATFORM',
    valueType: 'boolean',
    defaultValue: true,
  },
  {
    key: 'maintenance_mode',
    label: 'Maintenance Mode',
    description: 'Read-only safeguard: blocks non-staff posts, gifts, and shop purchases.',
    category: 'PLATFORM',
    valueType: 'boolean',
    defaultValue: false,
  },
];

const DEFINITION_MAP = new Map<PlatformConfigKey, ConfigFieldDefinition>(
  CONFIG_DEFINITIONS.map((def) => [def.key, def])
);

export const CORE_SEEDED_SETTING_KEYS = new Set<string>([
  'bot_username',
  'daily_checkin_reward_coins',
  'milestone_bonus_coins',
  'maintenance_mode',
]);

export function getDefaultPlatformConfig(): PlatformConfigSnapshot {
  return {
    starter_coins: 5,
    daily_checkin_reward_coins: 20,
    milestone_bonus_coins: 250,
    gift_recipient_share_percent: 80,
    coin_pack_500_stars: 50,
    coin_pack_1200_stars: 100,
    coin_pack_3000_stars: 220,
    streak_freeze_enabled: true,
    streak_freeze_price_coins: 150,
    streak_freeze_max_inventory: 5,
    streak_freeze_auto_protect: true,
    default_streak_reminder_time: '20:00',
    allow_anonymous_posts: true,
    max_post_length: 300,
    bot_username: 'NPostOfficialBot',
    allow_public_registration: true,
    maintenance_mode: false,
  };
}

function parseBooleanValue(raw: unknown, fallback: boolean): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase();
    if (trimmed === 'true' || trimmed === '1' || trimmed === 'yes') return true;
    if (trimmed === 'false' || trimmed === '0' || trimmed === 'no') return false;
  }
  return fallback;
}

export function resolvePlatformConfig(
  rows: ReadonlyArray<{ key: string; value: string }>
): PlatformConfigSnapshot {
  const snapshot = getDefaultPlatformConfig();
  const mutable = snapshot as unknown as Record<string, number | boolean | string>;
  const rowMap = new Map(rows.map((r) => [r.key, r.value]));

  for (const def of CONFIG_DEFINITIONS) {
    const raw = rowMap.get(def.key);
    if (raw === undefined) continue;

    if (def.valueType === 'number') {
      const n = Number(raw);
      if (Number.isFinite(n)) {
        const clamped = Math.round(n);
        if (
          (def.min === undefined || clamped >= def.min) &&
          (def.max === undefined || clamped <= def.max)
        ) {
          mutable[def.key] = clamped;
        }
      }
    } else if (def.valueType === 'boolean') {
      mutable[def.key] = parseBooleanValue(raw, Boolean(def.defaultValue));
    } else {
      const str = String(raw).trim();
      if (def.key === 'default_streak_reminder_time') {
        if (isValidReminderTime(str)) {
          snapshot.default_streak_reminder_time = str;
        }
      } else if (def.key === 'bot_username') {
        const clean = str.replace(/^@/, '');
        if (clean.length >= 3 && clean.length <= 64) {
          snapshot.bot_username = clean;
        }
      } else if (str.length > 0) {
        mutable[def.key] = str;
      }
    }
  }

  return snapshot;
}

export interface NormalizedConfigEntry {
  key: PlatformConfigKey;
  serializedValue: string;
  value: number | boolean | string;
}

export function validateConfigUpdates(
  updates: Record<string, unknown>
):
  | { ok: true; entries: NormalizedConfigEntry[] }
  | { ok: false; error: string } {
  const keys = Object.keys(updates);
  if (keys.length === 0) {
    return { ok: false, error: 'No configuration updates provided.' };
  }

  const entries: NormalizedConfigEntry[] = [];

  for (const rawKey of keys) {
    const def = DEFINITION_MAP.get(rawKey as PlatformConfigKey);
    if (!def) {
      return { ok: false, error: `Unknown configuration key: ${rawKey}` };
    }

    const rawVal = updates[rawKey];
    if (def.valueType === 'number') {
      const n = typeof rawVal === 'number' ? rawVal : Number(String(rawVal ?? '').trim());
      if (!Number.isFinite(n) || !Number.isInteger(n)) {
        return { ok: false, error: `${def.label} must be a whole integer.` };
      }
      if (def.min !== undefined && n < def.min) {
        return { ok: false, error: `${def.label} must be at least ${def.min}.` };
      }
      if (def.max !== undefined && n > def.max) {
        return { ok: false, error: `${def.label} cannot exceed ${def.max}.` };
      }
      entries.push({ key: def.key, value: n, serializedValue: String(n) });
    } else if (def.valueType === 'boolean') {
      if (
        typeof rawVal !== 'boolean' &&
        rawVal !== 'true' &&
        rawVal !== 'false'
      ) {
        return { ok: false, error: `${def.label} must be true or false.` };
      }
      const boolVal = rawVal === true || rawVal === 'true';
      entries.push({
        key: def.key,
        value: boolVal,
        serializedValue: String(boolVal),
      });
    } else {
      const str = String(rawVal ?? '').trim();
      if (def.key === 'default_streak_reminder_time') {
        if (!isValidReminderTime(str)) {
          return {
            ok: false,
            error: 'Default Reminder Time must be in 24-hour HH:MM format (e.g. 20:00).',
          };
        }
        entries.push({ key: def.key, value: str, serializedValue: str });
      } else if (def.key === 'bot_username') {
        const clean = str.replace(/^@/, '');
        if (!/^[A-Za-z0-9_]{3,64}$/.test(clean)) {
          return {
            ok: false,
            error: 'Bot username must be 3–64 letters, numbers, or underscores.',
          };
        }
        entries.push({ key: def.key, value: clean, serializedValue: clean });
      } else {
        if (!str || str.length > 200) {
          return { ok: false, error: `${def.label} must be 1–200 characters.` };
        }
        entries.push({ key: def.key, value: str, serializedValue: str });
      }
    }
  }

  return { ok: true, entries };
}

export interface RuntimeEnvSummary {
  nodeEnv: string;
  mongoConfigured: boolean;
  telegramBotConfigured: boolean;
  webhookSecretConfigured: boolean;
  appUrlConfigured: boolean;
  customSessionSecret: boolean;
  previewBypassEnabled: boolean;
  adminAllowlistCount: number;
  developerAllowlistCount: number;
}

export function getRuntimeEnvSummary(env: NodeJS.ProcessEnv = process.env): RuntimeEnvSummary {
  return {
    nodeEnv: env.NODE_ENV || 'development',
    mongoConfigured: Boolean(env.MONGODB_URI && env.MONGODB_URI.trim().length > 0),
    telegramBotConfigured: Boolean(
      env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_BOT_TOKEN.trim().length > 0
    ),
    webhookSecretConfigured: Boolean(
      env.TELEGRAM_WEBHOOK_SECRET && env.TELEGRAM_WEBHOOK_SECRET.trim().length > 0
    ),
    appUrlConfigured: Boolean(env.APP_URL && !/MY_APP_URL/i.test(env.APP_URL)),
    customSessionSecret: Boolean(
      env.SESSION_SECRET && env.SESSION_SECRET.trim().length >= 16
    ),
    previewBypassEnabled:
      env.ALLOW_PREVIEW_AUTH !== 'false' && env.NODE_ENV !== 'production',
    adminAllowlistCount: parseTelegramIdAllowlist(env.ADMIN_TELEGRAM_IDS).size,
    developerAllowlistCount: parseTelegramIdAllowlist(env.DEVELOPER_TELEGRAM_IDS).size,
  };
}

const PLATFORM_CONFIG_CACHE_KEY = 'npost:platform_config';

export async function invalidatePlatformConfigCache(): Promise<void> {
  await cacheDel(PLATFORM_CONFIG_CACHE_KEY);
}

export async function getPlatformConfig(): Promise<PlatformConfigSnapshot> {
  return cacheGetOrSet(PLATFORM_CONFIG_CACHE_KEY, 30, async () => {
    const db = await getCollections();
    const rows = await db.platform_settings.find().toArray();
    return resolvePlatformConfig(rows);
  });
}
