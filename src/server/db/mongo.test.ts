import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Binary } from 'mongodb';
import { escapeMongoRegex, extractCaseConflictDbName, resolveMongoConfig } from './config';
import { openSqliteCompatDatabase, SqliteCompatCollection } from './sqliteCompat';
import {
  isDuplicateKeyError,
  isLegacyDemoUser,
  purgeAllUserAndDemoData,
  runOneTimeDemoWipeIfNeeded,
  seedIfEmpty,
  toNodeBuffer,
} from './database';
import type { NPostCollections } from './types';

test('resolveMongoConfig reads MONGODB_URI and MONGODB_DB_NAME with safe defaults and placeholder detection', () => {
  // Missing URI -> fallback mode, default dbName 'npost'
  const noUri = resolveMongoConfig({});
  assert.equal(noUri.mode, 'sqlite-fallback');
  assert.equal(noUri.uri, null);
  assert.equal(noUri.dbName, 'npost');

  // Placeholder URI from .env.example -> fallback mode, respects MONGODB_DB_NAME
  const placeholder = resolveMongoConfig({
    MONGODB_URI: 'mongodb+srv://<db_username>:<db_password>@normies.tnvgks3.mongodb.net/',
    MONGODB_DB_NAME: 'npost_custom',
  });
  assert.equal(placeholder.mode, 'sqlite-fallback');
  assert.equal(placeholder.dbName, 'npost_custom');

  // Valid MongoDB Atlas URI without db in path -> mongodb mode + explicit MONGODB_DB_NAME
  const valid = resolveMongoConfig({
    MONGODB_URI: 'mongodb+srv://npost_user:StrongPass123@normies.tnvgks3.mongodb.net/?appName=NPost',
    MONGODB_DB_NAME: '  npost_bot_2  ',
  });
  assert.equal(valid.mode, 'mongodb');
  assert.equal(valid.dbName, 'npost_bot_2');
  assert.ok(valid.uri?.startsWith('mongodb+srv://'));

  // Blank MONGODB_DB_NAME falls back to URI path db or 'npost' (never 'test')
  const blankDb = resolveMongoConfig({
    MONGODB_URI: 'mongodb+srv://npost_user:StrongPass123@normies.tnvgks3.mongodb.net/',
    MONGODB_DB_NAME: '   ',
  });
  assert.equal(blankDb.mode, 'mongodb');
  assert.equal(blankDb.dbName, 'npost');

  const uriPathDb = resolveMongoConfig({
    MONGODB_URI: 'mongodb+srv://npost_user:StrongPass123@normies.tnvgks3.mongodb.net/NPostdb?retryWrites=true',
  });
  assert.equal(uriPathDb.mode, 'mongodb');
  assert.equal(uriPathDb.dbName, 'NPostdb');

  const quotedEnv = resolveMongoConfig({
    MONGODB_URI: '"mongodb+srv://npost_user:StrongPass123@normies.tnvgks3.mongodb.net/"',
    MONGODB_DB_NAME: "'NPostdb'",
  });
  assert.equal(quotedEnv.mode, 'mongodb');
  assert.equal(quotedEnv.dbName, 'NPostdb');
  assert.equal(
    quotedEnv.uri,
    'mongodb+srv://npost_user:StrongPass123@normies.tnvgks3.mongodb.net/'
  );
});

test('extractCaseConflictDbName parses existing database casing from MongoServerError', () => {
  const err = new Error(
    'db already exists with different case already have: [NPostdb] trying to create [npostdb]'
  );
  assert.equal(extractCaseConflictDbName(err), 'NPostdb');
  assert.equal(extractCaseConflictDbName(new Error('unrelated error')), null);
});

test('escapeMongoRegex neutralizes regex metacharacters in search input', () => {
  const escaped = escapeMongoRegex('alice.*+?^${}()|[]\\');
  const re = new RegExp(escaped, 'i');
  assert.equal(re.test('alice.*+?^${}()|[]\\'), true);
  assert.equal(re.test('alice123'), false);
});

test('toNodeBuffer converts Buffer, Uint8Array, and MongoDB Binary cleanly', () => {
  const sample = Buffer.from([1, 2, 3, 4, 5]);
  assert.deepEqual(toNodeBuffer(sample), sample);
  assert.deepEqual(toNodeBuffer(new Uint8Array([1, 2, 3, 4, 5])), sample);
  assert.deepEqual(toNodeBuffer(new Binary(sample)), sample);
});

test('SqliteCompatCollection handles CRUD, atomic $inc/$max, duplicate keys, clean public seedIfEmpty, and purgeAllUserAndDemoData', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'npost-mongo-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const sqlite = openSqliteCompatDatabase(dbPath);

  const col = <T extends { _id: string }>(name: string) =>
    new SqliteCompatCollection<T>(sqlite, name);

  const collections: NPostCollections = {
    users: col('users'),
    role_permissions: col('role_permissions'),
    user_custom_permissions: col('user_custom_permissions'),
    sessions: col('sessions'),
    user_settings: col('user_settings'),
    follows: col('follows'),
    user_blocks: col('user_blocks'),
    user_mutes: col('user_mutes'),
    posts: col('posts'),
    comments: col('comments'),
    post_likes: col('post_likes'),
    comment_likes: col('comment_likes'),
    post_reposts: col('post_reposts'),
    saved_posts: col('saved_posts'),
    reports: col('reports'),
    friend_streaks: col('friend_streaks'),
    couple_streaks: col('couple_streaks'),
    group_streaks: col('group_streaks'),
    group_members: col('group_members'),
    streak_checkins: col('streak_checkins'),
    streak_invitations: col('streak_invitations'),
    achievements: col('achievements'),
    user_achievements: col('user_achievements'),
    gifts: col('gifts'),
    wallets: col('wallets'),
    wallet_transactions: col('wallet_transactions'),
    gift_transactions: col('gift_transactions'),
    coin_purchases: col('coin_purchases'),
    premium_subscriptions: col('premium_subscriptions'),
    notifications: col('notifications'),
    announcements: col('announcements'),
    telegram_webhook_events: col('telegram_webhook_events'),
    platform_settings: col('platform_settings'),
    admin_audit_logs: col('admin_audit_logs'),
    media_assets: col('media_assets'),
  };

  // Clean public bootstrap seeds only system catalogs & settings (0 demo users/posts)
  await seedIfEmpty(collections);
  assert.equal(await collections.users.countDocuments(), 0);
  assert.equal(await collections.posts.countDocuments(), 0);
  assert.equal(await collections.role_permissions.countDocuments(), 5);
  assert.equal(await collections.gifts.countDocuments(), 4);
  assert.equal(await collections.achievements.countDocuments(), 6);
  assert.equal(await collections.platform_settings.countDocuments(), 4);

  const nowIso = new Date().toISOString();
  await collections.users.insertOne({
    _id: 'u_pub_1',
    telegramId: '100001',
    username: 'publicuser',
    displayName: 'Public User',
    avatarInitials: 'P',
    avatarColor: 'from-[#8B35F5] to-[#B14AFF]',
    avatarUrl: null,
    telegramPhotoUrl: null,
    coverUrl: null,
    coverMimeType: null,
    coverGradient: 'from-[#2A154B] via-[#1B1230] to-[#09080F]',
    bio: '',
    categoryLabel: 'Member',
    telegramVerified: false,
    telegramConnected: true,
    role: 'USER',
    status: 'ACTIVE',
    timezone: 'UTC',
    followersSeed: 0,
    followingSeed: 0,
    currentStreakDays: 0,
    totalStreakDays: 0,
    longestStreakDays: 0,
    createdAt: nowIso,
  });

  await collections.wallets.insertOne({
    _id: 'u_pub_1',
    userId: 'u_pub_1',
    balance: 250,
    totalEarned: 250,
    totalSpent: 0,
    updatedAt: nowIso,
  });

  // Conditional $gte debit + $inc
  const okDebit = await collections.wallets.updateOne(
    { _id: 'u_pub_1', balance: { $gte: 100 } },
    { $inc: { balance: -100, totalSpent: 100 } }
  );
  assert.equal(okDebit.modifiedCount, 1);

  const overDebit = await collections.wallets.updateOne(
    { _id: 'u_pub_1', balance: { $gte: 999_999 } },
    { $inc: { balance: -999_999 } }
  );
  assert.equal(overDebit.modifiedCount, 0);

  // Duplicate key detection
  await collections.streak_checkins.insertOne({
    _id: 'dup_key_test',
    streakType: 'FRIEND',
    streakId: 'fs_1',
    userId: 'u_pub_1',
    dayKey: '2026-12-13',
    createdAt: nowIso,
  });

  let dupCaught = false;
  try {
    await collections.streak_checkins.insertOne({
      _id: 'dup_key_test',
      streakType: 'FRIEND',
      streakId: 'fs_1',
      userId: 'u_pub_1',
      dayKey: '2026-12-13',
      createdAt: nowIso,
    });
  } catch (err) {
    dupCaught = isDuplicateKeyError(err);
  }
  assert.equal(dupCaught, true);

  // Binary blob storage round-trip
  const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  await collections.media_assets.insertOne({
    _id: 'med_test_1',
    userId: 'u_pub_1',
    kind: 'avatar',
    mimeType: 'image/png',
    data: payload,
    byteSize: payload.length,
    createdAt: nowIso,
  });
  const storedMedia = await collections.media_assets.findOne({ _id: 'med_test_1' });
  assert.deepEqual(toNodeBuffer(storedMedia?.data), payload);

  // Field projection inclusion & exclusion in SqliteCompatCollection
  const projectedUser = await collections.users.findOne(
    { _id: 'u_pub_1' },
    { projection: { _id: 1, username: 1, role: 1 } }
  );
  assert.deepEqual(Object.keys(projectedUser ?? {}).sort(), ['_id', 'role', 'username']);

  const excludedUser = await collections.users.findOne(
    { _id: 'u_pub_1' },
    { projection: { bio: 0, coverGradient: 0 } }
  );
  assert.equal(excludedUser?.bio, undefined);
  assert.equal(excludedUser?.username, 'publicuser');

  // Purge wipes all user/demo data and restores system catalogs cleanly
  await purgeAllUserAndDemoData(collections);
  assert.equal(await collections.users.countDocuments(), 0);
  assert.equal(await collections.wallets.countDocuments(), 0);
  assert.equal(await collections.streak_checkins.countDocuments(), 0);
  assert.equal(await collections.media_assets.countDocuments(), 0);
  assert.equal(await collections.role_permissions.countDocuments(), 5);
  assert.equal(await collections.gifts.countDocuments(), 4);
  assert.equal(await collections.achievements.countDocuments(), 6);
  assert.equal(await collections.platform_settings.countDocuments(), 4);

  sqlite.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('runOneTimeDemoWipeIfNeeded wipes legacy demo users and posts while preserving real Telegram accounts', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'npost-wipe-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const sqlite = openSqliteCompatDatabase(dbPath);
  const col = <T extends { _id: string }>(name: string) =>
    new SqliteCompatCollection<T>(sqlite, name);

  const collections: NPostCollections = {
    users: col('users'),
    role_permissions: col('role_permissions'),
    user_custom_permissions: col('user_custom_permissions'),
    sessions: col('sessions'),
    user_settings: col('user_settings'),
    follows: col('follows'),
    user_blocks: col('user_blocks'),
    user_mutes: col('user_mutes'),
    posts: col('posts'),
    comments: col('comments'),
    post_likes: col('post_likes'),
    comment_likes: col('comment_likes'),
    post_reposts: col('post_reposts'),
    saved_posts: col('saved_posts'),
    reports: col('reports'),
    friend_streaks: col('friend_streaks'),
    couple_streaks: col('couple_streaks'),
    group_streaks: col('group_streaks'),
    group_members: col('group_members'),
    streak_checkins: col('streak_checkins'),
    streak_invitations: col('streak_invitations'),
    achievements: col('achievements'),
    user_achievements: col('user_achievements'),
    gifts: col('gifts'),
    wallets: col('wallets'),
    wallet_transactions: col('wallet_transactions'),
    gift_transactions: col('gift_transactions'),
    coin_purchases: col('coin_purchases'),
    premium_subscriptions: col('premium_subscriptions'),
    notifications: col('notifications'),
    announcements: col('announcements'),
    telegram_webhook_events: col('telegram_webhook_events'),
    platform_settings: col('platform_settings'),
    admin_audit_logs: col('admin_audit_logs'),
    media_assets: col('media_assets'),
  };

  await seedIfEmpty(collections);
  const nowIso = new Date().toISOString();

  const demoUser = {
    _id: 'u_alice',
    telegramId: '10002',
    username: 'alice',
    displayName: 'Alice',
    avatarInitials: 'A',
    avatarColor: 'from-pink-500 to-rose-500',
    avatarUrl: null,
    telegramPhotoUrl: null,
    coverUrl: null,
    coverMimeType: null,
    coverGradient: 'from-[#2A154B] via-[#1B1230] to-[#09080F]',
    bio: '',
    categoryLabel: 'Member',
    telegramVerified: false,
    telegramConnected: false,
    role: 'USER' as const,
    status: 'ACTIVE' as const,
    timezone: 'UTC',
    followersSeed: 0,
    followingSeed: 0,
    currentStreakDays: 0,
    totalStreakDays: 0,
    longestStreakDays: 0,
    createdAt: nowIso,
  };

  const realUser = {
    ...demoUser,
    _id: 'u_9f8e7d6c5b',
    telegramId: '598123456',
    username: 'hamdal',
    displayName: 'Hamdal',
    telegramConnected: true,
    role: 'ADMIN' as const,
  };

  assert.equal(isLegacyDemoUser(demoUser), true);
  assert.equal(isLegacyDemoUser(realUser), false);

  await collections.users.insertMany([demoUser, realUser]);
  await collections.posts.insertMany([
    {
      _id: 'p_demo_1',
      authorId: demoUser._id,
      content: 'Demo post',
      hashtags: [],
      mediaUrls: [],
      replyPolicy: 'EVERYONE',
      quotedPostId: null,
      viewsCount: 1,
      moderationStatus: 'VISIBLE',
      moderationReason: null,
      createdAt: nowIso,
    },
    {
      _id: 'p_real_1',
      authorId: realUser._id,
      content: 'Real post',
      hashtags: [],
      mediaUrls: [],
      replyPolicy: 'EVERYONE',
      quotedPostId: null,
      viewsCount: 1,
      moderationStatus: 'VISIBLE',
      moderationReason: null,
      createdAt: nowIso,
    },
  ]);

  await runOneTimeDemoWipeIfNeeded(collections);

  assert.equal(await collections.users.countDocuments(), 1);
  assert.equal((await collections.users.findOne({ _id: realUser._id }))?.username, 'hamdal');
  assert.equal(await collections.users.findOne({ _id: demoUser._id }), null);
  assert.equal(await collections.posts.countDocuments(), 1);
  assert.equal((await collections.posts.findOne({ _id: 'p_real_1' }))?.content, 'Real post');
  assert.equal(await collections.posts.findOne({ _id: 'p_demo_1' }), null);

  sqlite.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
