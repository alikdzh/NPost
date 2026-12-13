import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_ROLE_PERMISSIONS } from '../core/rbac';
import { getLocalDayKey, getPreviousDayKey } from '../core/streakRules';
import { PermissionKey, RoleName } from '../../shared/types';

let dbInstance: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;

  const dbPath = process.env.DATABASE_PATH || path.resolve(process.cwd(), 'data', 'npost.db');
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  initSchema(db);
  seedIfEmpty(db);
  dbInstance = db;
  return db;
}

export function withTransaction<T>(fn: (db: DatabaseSync) => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn(db);
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      telegram_id TEXT UNIQUE NOT NULL,
      username TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL,
      avatar_initials TEXT NOT NULL,
      avatar_color TEXT NOT NULL,
      avatar_url TEXT,
      telegram_photo_url TEXT,
      cover_url TEXT,
      cover_mime_type TEXT,
      cover_gradient TEXT NOT NULL DEFAULT 'from-[#2A154B] via-[#1B1230] to-[#09080F]',
      bio TEXT NOT NULL DEFAULT '',
      category_label TEXT NOT NULL DEFAULT 'Member',
      telegram_verified INTEGER NOT NULL DEFAULT 0,
      telegram_connected INTEGER NOT NULL DEFAULT 1,
      role TEXT NOT NULL DEFAULT 'USER',
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      timezone TEXT NOT NULL DEFAULT 'UTC',
      followers_seed INTEGER NOT NULL DEFAULT 0,
      following_seed INTEGER NOT NULL DEFAULT 0,
      current_streak_days INTEGER NOT NULL DEFAULT 0,
      total_streak_days INTEGER NOT NULL DEFAULT 0,
      longest_streak_days INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS role_permissions (
      role TEXT NOT NULL,
      permission TEXT NOT NULL,
      PRIMARY KEY (role, permission)
    );

    CREATE TABLE IF NOT EXISTS user_custom_permissions (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      permission TEXT NOT NULL,
      PRIMARY KEY (user_id, permission)
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      auth_method TEXT NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS user_settings (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      privacy_profile_visibility TEXT NOT NULL DEFAULT 'PUBLIC',
      show_streak_on_profile INTEGER NOT NULL DEFAULT 1,
      allow_streak_invites INTEGER NOT NULL DEFAULT 1,
      notifications_social INTEGER NOT NULL DEFAULT 1,
      notifications_streaks INTEGER NOT NULL DEFAULT 1,
      notifications_gifts INTEGER NOT NULL DEFAULT 1,
      notifications_telegram_bot INTEGER NOT NULL DEFAULT 1,
      theme TEXT NOT NULL DEFAULT 'OBSIDIAN_VIOLET',
      language TEXT NOT NULL DEFAULT 'en'
    );

    CREATE TABLE IF NOT EXISTS follows (
      follower_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      following_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (follower_id, following_id)
    );

    CREATE TABLE IF NOT EXISTS user_blocks (
      blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (blocker_id, blocked_id)
    );

    CREATE TABLE IF NOT EXISTS user_mutes (
      muter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      muted_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (muter_id, muted_id)
    );

    CREATE TABLE IF NOT EXISTS posts (
      id TEXT PRIMARY KEY,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      hashtags_json TEXT NOT NULL DEFAULT '[]',
      media_urls_json TEXT NOT NULL DEFAULT '[]',
      reply_policy TEXT NOT NULL DEFAULT 'EVERYONE',
      quoted_post_id TEXT REFERENCES posts(id) ON DELETE SET NULL,
      views_count INTEGER NOT NULL DEFAULT 1,
      moderation_status TEXT NOT NULL DEFAULT 'VISIBLE',
      moderation_reason TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at DESC);

    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      parent_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      moderation_status TEXT NOT NULL DEFAULT 'VISIBLE',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS post_likes (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, post_id)
    );

    CREATE TABLE IF NOT EXISTS comment_likes (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, comment_id)
    );

    CREATE TABLE IF NOT EXISTS post_reposts (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      is_stitch INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, post_id)
    );

    CREATE TABLE IF NOT EXISTS saved_posts (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, post_id)
    );

    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY,
      reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      reviewed_by TEXT REFERENCES users(id),
      resolution_note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS friend_streaks (
      id TEXT PRIMARY KEY,
      user_a_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_b_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      current_days INTEGER NOT NULL DEFAULT 0,
      longest_days INTEGER NOT NULL DEFAULT 0,
      last_completed_day TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (user_a_id, user_b_id)
    );

    CREATE TABLE IF NOT EXISTS couple_streaks (
      id TEXT PRIMARY KEY,
      user_a_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_b_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      current_days INTEGER NOT NULL DEFAULT 0,
      longest_days INTEGER NOT NULL DEFAULT 0,
      last_completed_day TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (user_a_id, user_b_id)
    );

    CREATE TABLE IF NOT EXISTS group_streaks (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      visibility TEXT NOT NULL DEFAULT 'PUBLIC',
      min_members_per_day INTEGER NOT NULL DEFAULT 3,
      current_days INTEGER NOT NULL DEFAULT 0,
      longest_days INTEGER NOT NULL DEFAULT 0,
      last_completed_day TEXT,
      telegram_chat_id TEXT,
      telegram_chat_title TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS group_members (
      group_id TEXT NOT NULL REFERENCES group_streaks(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'MEMBER',
      joined_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (group_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS streak_checkins (
      id TEXT PRIMARY KEY,
      streak_type TEXT NOT NULL,
      streak_id TEXT NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day_key TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (streak_type, streak_id, user_id, day_key)
    );

    CREATE TABLE IF NOT EXISTS streak_invitations (
      id TEXT PRIMARY KEY,
      invitation_type TEXT NOT NULL,
      sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      group_id TEXT REFERENCES group_streaks(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'PENDING',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS achievements (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      icon TEXT NOT NULL,
      reward_coins INTEGER NOT NULL DEFAULT 100,
      enabled INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS user_achievements (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      achievement_id TEXT NOT NULL REFERENCES achievements(id) ON DELETE CASCADE,
      unlocked_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, achievement_id)
    );

    CREATE TABLE IF NOT EXISTS gifts (
      id TEXT PRIMARY KEY,
      slug TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      icon TEXT NOT NULL,
      description TEXT NOT NULL,
      coin_price INTEGER NOT NULL,
      category TEXT NOT NULL DEFAULT 'FEATURED',
      enabled INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS wallets (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      balance INTEGER NOT NULL DEFAULT 0,
      total_earned INTEGER NOT NULL DEFAULT 0,
      total_spent INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS wallet_transactions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      amount INTEGER NOT NULL,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_wallet_tx_user ON wallet_transactions(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS gift_transactions (
      id TEXT PRIMARY KEY,
      gift_id TEXT NOT NULL REFERENCES gifts(id),
      sender_id TEXT NOT NULL REFERENCES users(id),
      recipient_id TEXT NOT NULL REFERENCES users(id),
      coin_price INTEGER NOT NULL,
      message TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS coin_purchases (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id),
      package_code TEXT NOT NULL,
      coins_amount INTEGER NOT NULL,
      stars_amount INTEGER NOT NULL,
      telegram_payment_charge_id TEXT UNIQUE,
      status TEXT NOT NULL DEFAULT 'COMPLETED',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS premium_subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      plan TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      auto_renew INTEGER NOT NULL DEFAULT 1,
      accent_theme TEXT NOT NULL DEFAULT 'VIOLET_PRISM',
      started_at TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      type TEXT NOT NULL,
      actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      invitation_id TEXT,
      invitation_type TEXT,
      target_route TEXT,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS announcements (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      target_segment TEXT NOT NULL DEFAULT 'ALL',
      created_by TEXT NOT NULL REFERENCES users(id),
      delivered_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'PUBLISHED',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS telegram_webhook_events (
      update_id INTEGER PRIMARY KEY,
      event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      processed_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS platform_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_by TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS admin_audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL REFERENCES users(id),
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      target_entity TEXT NOT NULL,
      target_id TEXT NOT NULL,
      previous_state TEXT,
      new_state TEXT,
      reason TEXT NOT NULL,
      request_ip TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_audit_created ON admin_audit_logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS media_assets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      data BLOB NOT NULL,
      byte_size INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_media_user ON media_assets(user_id, created_at DESC);
  `);

  // Safe idempotent migration for pre-existing npost.db files
  const userCols = (
    db.prepare('PRAGMA table_info(users)').all() as { name: string }[]
  ).map((c) => c.name);
  if (!userCols.includes('telegram_photo_url')) {
    db.exec('ALTER TABLE users ADD COLUMN telegram_photo_url TEXT;');
    db.exec('UPDATE users SET telegram_photo_url = avatar_url WHERE avatar_url IS NOT NULL;');
  }
  if (!userCols.includes('cover_url')) {
    db.exec('ALTER TABLE users ADD COLUMN cover_url TEXT;');
  }
  if (!userCols.includes('cover_mime_type')) {
    db.exec('ALTER TABLE users ADD COLUMN cover_mime_type TEXT;');
  }
}

function seedIfEmpty(db: DatabaseSync): void {
  const existing = db.prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
  if (existing.cnt > 0) return;

  const today = getLocalDayKey(new Date(), 'UTC');
  const yesterday = getPreviousDayKey(today);

  // Seed default role permissions
  const insertRolePerm = db.prepare(
    'INSERT OR IGNORE INTO role_permissions (role, permission) VALUES (?, ?)'
  );
  (Object.keys(DEFAULT_ROLE_PERMISSIONS) as RoleName[]).forEach((role) => {
    DEFAULT_ROLE_PERMISSIONS[role].forEach((perm: PermissionKey) => {
      insertRolePerm.run(role, perm);
    });
  });

  // Seed users matching the NPost Prototype UI + all 5 RBAC roles
  const users = [
    {
      id: 'u_nadia',
      tg: '100001',
      username: 'nadiaanindya',
      name: 'Nadia Anindya',
      initials: 'N',
      color: 'from-[#8B35F5] to-[#B14AFF]',
      bio: 'Designing better habits, one day at a time.\nBuilding things with good people.',
      cat: 'Product Designer',
      verified: 1,
      role: 'ADMIN',
      followers: 2800,
      following: 418,
      cur: 128,
      tot: 1482,
      lng: 214,
      coins: 12840,
      earned: 18420,
      spent: 5580,
      premium: 1,
    },
    {
      id: 'u_dev',
      tg: '100000',
      username: 'ariakusuma',
      name: 'Aria Kusuma',
      initials: 'A',
      color: 'from-[#F59E0B] to-[#D97706]',
      bio: 'Principal platform architect at NPost. Maintaining streaks, bot webhooks & trust.',
      cat: 'Platform Lead',
      verified: 1,
      role: 'DEVELOPER',
      followers: 5400,
      following: 120,
      cur: 186,
      tot: 2140,
      lng: 250,
      coins: 48200,
      earned: 62000,
      spent: 13800,
      premium: 1,
    },
    {
      id: 'u_rani',
      tg: '100002',
      username: 'raniputri',
      name: 'Rani Putri',
      initials: 'R',
      color: 'from-[#EC4899] to-[#8B35F5]',
      bio: 'Community safety & morning habit champion. Always down for a 7AM check-in.',
      cat: 'Moderator',
      verified: 1,
      role: 'MODERATOR',
      followers: 1940,
      following: 312,
      cur: 108,
      tot: 1240,
      lng: 164,
      coins: 6420,
      earned: 9800,
      spent: 3380,
      premium: 1,
    },
    {
      id: 'u_mika',
      tg: '100003',
      username: 'mikasato',
      name: 'Mika Sato',
      initials: 'M',
      color: 'from-[#3B82F6] to-[#6366F1]',
      bio: 'Creator & member care specialist. Helping creators keep their momentum alive.',
      cat: 'Creator',
      verified: 1,
      role: 'SUPPORT',
      followers: 3120,
      following: 290,
      cur: 142,
      tot: 1710,
      lng: 195,
      coins: 8950,
      earned: 11200,
      spent: 2250,
      premium: 0,
    },
    {
      id: 'u_alya',
      tg: '100004',
      username: 'alyarahman',
      name: 'Alya Rahman',
      initials: 'A',
      color: 'from-[#A855F7] to-[#EC4899]',
      bio: 'Visual designer obsessed with daily rituals, coffee sketches, and couple streaks.',
      cat: 'Designer',
      verified: 1,
      role: 'USER',
      followers: 1680,
      following: 245,
      cur: 112,
      tot: 1310,
      lng: 150,
      coins: 4210,
      earned: 6100,
      spent: 1890,
      premium: 1,
    },
    {
      id: 'u_fajar',
      tg: '100005',
      username: 'fajarnoor',
      name: 'Fajar Noor',
      initials: 'F',
      color: 'from-[#10B981] to-[#059669]',
      bio: 'Marathon runner & early riser. Logging every sunrise mile on NPost.',
      cat: 'Runner',
      verified: 0,
      role: 'USER',
      followers: 920,
      following: 184,
      cur: 97,
      tot: 990,
      lng: 118,
      coins: 3180,
      earned: 4500,
      spent: 1320,
      premium: 0,
    },
    {
      id: 'u_ilham',
      tg: '100006',
      username: 'ilhamsidiq',
      name: 'Ilham Sidiq',
      initials: 'I',
      color: 'from-[#6366F1] to-[#8B35F5]',
      bio: 'Musician & indie producer. Tiny daily sessions add up to albums.',
      cat: 'Musician',
      verified: 0,
      role: 'USER',
      followers: 1140,
      following: 210,
      cur: 84,
      tot: 880,
      lng: 112,
      coins: 2940,
      earned: 3900,
      spent: 960,
      premium: 0,
    },
    {
      id: 'u_dimas',
      tg: '100007',
      username: 'dimas',
      name: 'Dimas Pratama',
      initials: 'D',
      color: 'from-[#8B35F5] to-[#EC4899]',
      bio: 'Building in public and keeping the 7AM Club accountable.',
      cat: 'Builder',
      verified: 0,
      role: 'USER',
      followers: 740,
      following: 195,
      cur: 92,
      tot: 940,
      lng: 120,
      coins: 2450,
      earned: 3200,
      spent: 750,
      premium: 0,
    },
  ];

  const insertUser = db.prepare(`
    INSERT INTO users (
      id, telegram_id, username, display_name, avatar_initials, avatar_color,
      bio, category_label, telegram_verified, role, followers_seed, following_seed,
      current_streak_days, total_streak_days, longest_streak_days
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertWallet = db.prepare(
    'INSERT INTO wallets (user_id, balance, total_earned, total_spent) VALUES (?, ?, ?, ?)'
  );
  const insertSettings = db.prepare('INSERT INTO user_settings (user_id) VALUES (?)');
  const insertPremium = db.prepare(
    `INSERT INTO premium_subscriptions (id, user_id, plan, status, auto_renew, expires_at)
     VALUES (?, ?, 'MONTHLY', 'ACTIVE', 1, datetime('now', '+28 days'))`
  );

  for (const u of users) {
    insertUser.run(
      u.id,
      u.tg,
      u.username,
      u.name,
      u.initials,
      u.color,
      u.bio,
      u.cat,
      u.verified,
      u.role,
      u.followers,
      u.following,
      u.cur,
      u.tot,
      u.lng
    );
    insertWallet.run(u.id, u.coins, u.earned, u.spent);
    insertSettings.run(u.id);
    if (u.premium) {
      insertPremium.run(`prem_${u.id}`, u.id);
    }
  }

  // Follow graph so Nadia has followers/following
  const followPairs: [string, string][] = [
    ['u_nadia', 'u_rani'],
    ['u_nadia', 'u_alya'],
    ['u_nadia', 'u_mika'],
    ['u_nadia', 'u_ilham'],
    ['u_rani', 'u_nadia'],
    ['u_alya', 'u_nadia'],
    ['u_mika', 'u_nadia'],
    ['u_fajar', 'u_nadia'],
    ['u_dimas', 'u_nadia'],
    ['u_dev', 'u_nadia'],
  ];
  const insertFollow = db.prepare('INSERT OR IGNORE INTO follows (follower_id, following_id) VALUES (?, ?)');
  for (const [f1, f2] of followPairs) insertFollow.run(f1, f2);

  // Posts matching PDF Prototype UI
  const insertPost = db.prepare(`
    INSERT INTO posts (id, author_id, content, hashtags_json, media_urls_json, reply_policy, quoted_post_id, views_count, created_at)
    VALUES (?, ?, ?, ?, ?, 'EVERYONE', ?, ?, ?)
  `);

  insertPost.run(
    'p_fajar_1',
    'u_fajar',
    'Day 21 of showing up for myself. Tiny habits, big energy. ✨\n\nSome days are easy. Some days are a choice. I’m proud of choosing to show up today.',
    JSON.stringify(['#OOTD', '#DailyMomentum']),
    JSON.stringify(['card://momentum-sunrise']),
    null,
    2300,
    '2026-12-12T05:51:00.000Z'
  );
  insertPost.run(
    'p_rani_1',
    'u_rani',
    'Bikin Api Yukk 🔥 Keep your morning check-ins locked before 9 AM so our 7AM Club streak keeps climbing!',
    JSON.stringify(['#DailyMomentum']),
    JSON.stringify([]),
    null,
    134,
    '2026-12-12T06:05:00.000Z'
  );
  insertPost.run(
    'p_alya_1',
    'u_alya',
    'Congrats! Nothing beats stacking 21 consecutive mornings with the circle.',
    JSON.stringify(['#DailyMomentum']),
    JSON.stringify([]),
    'p_fajar_1',
    890,
    '2026-12-12T06:12:00.000Z'
  );
  insertPost.run(
    'p_nadia_1',
    'u_nadia',
    'Day 128 on NPost. Designing better habits with people who actually check in every single morning makes all the difference.',
    JSON.stringify(['#BuildInPublic', '#DailyMomentum']),
    JSON.stringify(['card://npost-studio']),
    null,
    1420,
    '2026-12-12T07:15:00.000Z'
  );
  insertPost.run(
    'p_dev_1',
    'u_dev',
    'Rolled out timezone-aware streak boundaries and immutable coin ledgers across all NPost Mini App groups today. Check your badges!',
    JSON.stringify(['#BuildInPublic']),
    JSON.stringify([]),
    null,
    3150,
    '2026-12-12T08:00:00.000Z'
  );
  insertPost.run(
    'p_mika_1',
    'u_mika',
    'Tip for creators: link your Telegram community chat to an NPost Group Streak so members get automated morning reminders.',
    JSON.stringify(['#DailyMomentum', '#BuildInPublic']),
    JSON.stringify([]),
    null,
    980,
    '2026-12-12T09:10:00.000Z'
  );

  // Likes, reposts, comments
  const insertLike = db.prepare('INSERT OR IGNORE INTO post_likes (user_id, post_id) VALUES (?, ?)');
  insertLike.run('u_nadia', 'p_fajar_1');
  insertLike.run('u_rani', 'p_nadia_1');
  insertLike.run('u_alya', 'p_nadia_1');
  insertLike.run('u_mika', 'p_dev_1');
  insertLike.run('u_rani', 'p_dev_1');

  const insertComment = db.prepare(
    'INSERT INTO comments (id, post_id, parent_id, author_id, content, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  insertComment.run(
    'c_1',
    'p_fajar_1',
    null,
    'u_dimas',
    'This is the kind of consistency that lasts.',
    '2026-12-12T06:20:00.000Z'
  );
  insertComment.run(
    'c_2',
    'p_fajar_1',
    null,
    'u_mika',
    'Keep stacking those small wins.',
    '2026-12-12T06:25:00.000Z'
  );
  insertComment.run(
    'c_3',
    'p_fajar_1',
    'c_1',
    'u_nadia',
    'Rooting for day 30 next!',
    '2026-12-12T06:30:00.000Z'
  );

  // Streaks: Friend (Nadia x Ilham 42d, Nadia x Rani 42d, Nadia x Mika 17d), Couple (Nadia x Alya 89d)
  const insertFriend = db.prepare(`
    INSERT INTO friend_streaks (id, user_a_id, user_b_id, current_days, longest_days, last_completed_day)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  insertFriend.run('fs_nadia_ilham', 'u_nadia', 'u_ilham', 42, 48, today);
  insertFriend.run('fs_nadia_rani', 'u_nadia', 'u_rani', 42, 65, yesterday);
  insertFriend.run('fs_nadia_mika', 'u_nadia', 'u_mika', 17, 29, yesterday);

  const insertCheckin = db.prepare(
    'INSERT OR IGNORE INTO streak_checkins (id, streak_type, streak_id, user_id, day_key, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  );
  // Both Nadia and Ilham checked in today for fs_nadia_ilham (matches PDF Friend Streak 2/2)
  insertCheckin.run('ci_1', 'FRIEND', 'fs_nadia_ilham', 'u_nadia', today, '2026-12-13T07:45:00.000Z');
  insertCheckin.run('ci_2', 'FRIEND', 'fs_nadia_ilham', 'u_ilham', today, '2026-12-13T08:05:00.000Z');

  // Couple streak: Nadia x Alya 89 days; Alya checked in today, Nadia waiting (matches PDF Couple Streak 1/2!)
  db.prepare(`
    INSERT INTO couple_streaks (id, user_a_id, user_b_id, current_days, longest_days, last_completed_day, status)
    VALUES ('cs_nadia_alya', 'u_nadia', 'u_alya', 89, 89, ?, 'ACTIVE')
  `).run(yesterday);
  insertCheckin.run('ci_3', 'COUPLE', 'cs_nadia_alya', 'u_alya', today, '2026-12-13T08:12:00.000Z');

  // Group streaks: The 7AM Club (26 days, 4/5 checked in today) and Design Daily (26 days, 5/5)
  db.prepare(`
    INSERT INTO group_streaks (id, name, description, owner_id, visibility, min_members_per_day, current_days, longest_days, last_completed_day, telegram_chat_id, telegram_chat_title)
    VALUES
      ('gs_7am', 'The 7AM Club', 'Small starts, strong finishes.', 'u_nadia', 'PUBLIC', 3, 26, 34, ?, '-100777001', '7AM Club Telegram'),
      ('gs_design', 'Design Daily', 'Ship one micro-interaction or sketch every day.', 'u_alya', 'INVITE_ONLY', 3, 26, 26, ?, '-100777002', 'Design Daily TG')
  `).run(yesterday, today);

  const insertMember = db.prepare('INSERT INTO group_members (group_id, user_id, role) VALUES (?, ?, ?)');
  insertMember.run('gs_7am', 'u_rani', 'MEMBER');
  insertMember.run('gs_7am', 'u_dimas', 'MEMBER');
  insertMember.run('gs_7am', 'u_mika', 'MEMBER');
  insertMember.run('gs_7am', 'u_nadia', 'OWNER');
  insertMember.run('gs_7am', 'u_alya', 'MEMBER');

  insertMember.run('gs_design', 'u_alya', 'OWNER');
  insertMember.run('gs_design', 'u_nadia', 'MEMBER');
  insertMember.run('gs_design', 'u_rani', 'MEMBER');
  insertMember.run('gs_design', 'u_mika', 'MEMBER');
  insertMember.run('gs_design', 'u_ilham', 'MEMBER');

  // 4/5 checked in for 7AM Club (Rani, Dimas, Mika, Nadia checked in; Alya waiting — matches PDF!)
  insertCheckin.run('ci_4', 'GROUP', 'gs_7am', 'u_rani', today, '2026-12-13T08:00:00.000Z');
  insertCheckin.run('ci_5', 'GROUP', 'gs_7am', 'u_dimas', today, '2026-12-13T08:01:00.000Z');
  insertCheckin.run('ci_6', 'GROUP', 'gs_7am', 'u_mika', today, '2026-12-13T08:02:00.000Z');
  insertCheckin.run('ci_7', 'GROUP', 'gs_7am', 'u_nadia', today, '2026-12-13T08:03:00.000Z');

  // 5/5 for Design Daily
  ['u_alya', 'u_nadia', 'u_rani', 'u_mika', 'u_ilham'].forEach((uid, idx) => {
    insertCheckin.run(`ci_dd_${idx}`, 'GROUP', 'gs_design', uid, today, '2026-12-13T08:30:00.000Z');
  });

  // Gifts catalog (matching PDF Shop & Send a Gift)
  const insertGift = db.prepare(`
    INSERT INTO gifts (id, slug, name, icon, description, coin_price, category, enabled)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)
  `);
  insertGift.run('g_flame', 'flame', 'Flame', 'flame', 'Keep their streak burning bright.', 120, 'FEATURED');
  insertGift.run('g_heart', 'heart', 'Heart', 'heart', 'Send warm appreciation to a friend.', 80, 'FEATURED');
  insertGift.run('g_star', 'star', 'Star', 'star', 'Celebrate a shining daily milestone.', 60, 'STANDARD');
  insertGift.run('g_trophy', 'trophy', 'Trophy', 'trophy', 'Crown a legendary streak champion.', 240, 'PREMIUM');

  // Wallet transactions for Nadia (matching PDF Wallet)
  const insertTx = db.prepare(`
    INSERT INTO wallet_transactions (id, user_id, type, amount, title, subtitle, created_at)
    VALUES (?, 'u_nadia', ?, ?, ?, ?, ?)
  `);
  insertTx.run('wtx_1', 'DAILY_CHECKIN', 20, 'Daily check-in reward', 'Today', '2026-12-13T08:03:00.000Z');
  insertTx.run('wtx_2', 'GIFT_RECEIVED', 100, 'Gift from Rani', 'Yesterday', '2026-12-12T17:40:00.000Z');
  insertTx.run('wtx_3', 'MILESTONE_REWARD', 250, '30-day milestone', 'Dec 8', '2026-12-08T09:00:00.000Z');
  insertTx.run('wtx_4', 'GIFT_SENT', -80, 'Gift sent to Mika', 'Dec 6', '2026-12-06T14:20:00.000Z');

  // Achievements (matching PDF Profile)
  const achievements = [
    ['ach_100_day', '100_DAY_CLUB', '100 DAY CLUB', 'Maintain a 100-day continuous streak.', 'flame', 500],
    ['ach_1k_streak', '1K_STREAK', '1K STREAK', 'Accumulate 1,000 total streak days.', 'zap', 750],
    ['ach_couple', 'COUPLE_GOALS', 'COUPLE GOALS', 'Reach 60+ days on a Couple Streak.', 'heart', 300],
    ['ach_100_post', '100_POST', '100 POST', 'Share 100 moments with your circle.', 'sparkles', 250],
    ['ach_admin', 'ADMIN', 'ADMIN', 'Verified NPost Community Administrator.', 'shield', 0],
    ['ach_s2_prem', 'S2_PREMIUM', 'S2 PREMIUM', 'Season 2 NPost Premium Supporter.', 'crown', 200],
  ] as const;
  const insAch = db.prepare(
    'INSERT INTO achievements (id, code, title, description, icon, reward_coins) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const insUA = db.prepare('INSERT INTO user_achievements (user_id, achievement_id) VALUES (?, ?)');
  for (const [id, code, title, desc, icon, coins] of achievements) {
    insAch.run(id, code, title, desc, icon, coins);
    insUA.run('u_nadia', id);
  }

  // Pending streak invitation & notifications (matching PDF Notifications screen)
  db.prepare(`
    INSERT INTO streak_invitations (id, invitation_type, sender_id, recipient_id, status)
    VALUES ('inv_fajar_1', 'FRIEND', 'u_fajar', 'u_nadia', 'PENDING')
  `).run();

  const insNotif = db.prepare(`
    INSERT INTO notifications (id, user_id, category, type, actor_id, title, body, invitation_id, invitation_type, is_read, created_at)
    VALUES (?, 'u_nadia', ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `);
  insNotif.run('n_1', 'SOCIAL', 'LIKE', 'u_rani', 'Rani liked your post', 'Your little wins are inspiring.', null, null, '2026-12-13T08:25:00.000Z');
  insNotif.run('n_2', 'SOCIAL', 'COMMENT', 'u_dimas', 'Dimas commented', '“Keep going — 30 days next!”', null, null, '2026-12-13T08:10:00.000Z');
  insNotif.run('n_3', 'STREAK', 'STREAK_INVITE', 'u_fajar', 'Fajar invited you to a friend streak', 'Accept the invitation to begin together.', 'inv_fajar_1', 'FRIEND', '2026-12-13T07:30:00.000Z');
  insNotif.run('n_4', 'STREAK', 'GROUP_MILESTONE', 'u_rani', 'Group streak achieved', 'The 7AM Club completed day 26.', null, null, '2026-12-13T05:15:00.000Z');
  insNotif.run('n_5', 'GIFTS', 'GIFT_RECEIVED', 'u_rani', 'You received a Flame gift', 'Rani sent you a Flame gift.', null, null, '2026-12-12T17:40:00.000Z');
  insNotif.run('n_6', 'STREAK', 'ACHIEVEMENT', null, 'New achievement unlocked', 'You’ve earned the 100-day badge.', null, null, '2026-12-12T12:00:00.000Z');

  // Sample pending report for Admin/Moderator queue
  db.prepare(`
    INSERT INTO reports (id, reporter_id, target_type, target_id, reason, status)
    VALUES ('rep_1', 'u_dimas', 'POST', 'p_fajar_1', 'Check hashtag relevance in #OOTD', 'PENDING')
  `).run();

  // Sample announcement & initial audit log
  db.prepare(`
    INSERT INTO announcements (id, title, body, target_segment, created_by, delivered_count)
    VALUES ('ann_1', 'Welcome to NPost Season 2', 'Daily streaks, Telegram group sync, and NPost Coins are live for everyone.', 'ALL', 'u_dev', 8)
  `).run();

  db.prepare(`
    INSERT INTO admin_audit_logs (id, actor_id, actor_role, action, target_entity, target_id, previous_state, new_state, reason)
    VALUES ('aud_1', 'u_dev', 'DEVELOPER', 'SYSTEM_BOOTSTRAP', 'PLATFORM', 'npost', NULL, '{"version":"2.0.0"}', 'Initial NPost platform provisioning')
  `).run();

  // Platform settings
  const insSetting = db.prepare('INSERT OR IGNORE INTO platform_settings (key, value, updated_by) VALUES (?, ?, ?)');
  insSetting.run('bot_username', process.env.TELEGRAM_BOT_USERNAME || 'NPostOfficialBot', 'u_dev');
  insSetting.run('daily_checkin_reward_coins', '20', 'u_dev');
  insSetting.run('milestone_bonus_coins', '250', 'u_dev');
  insSetting.run('maintenance_mode', 'false', 'u_dev');
}
