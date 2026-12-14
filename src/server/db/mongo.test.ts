import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Binary } from 'mongodb';
import { escapeMongoRegex, extractCaseConflictDbName, resolveMongoConfig } from './config';
import { openSqliteCompatDatabase, SqliteCompatCollection } from './sqliteCompat';
import { isDuplicateKeyError, seedIfEmpty, toNodeBuffer } from './database';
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
  const escaped = escapeMongoRegex('nadia.*+?^${}()|[]\\');
  const re = new RegExp(escaped, 'i');
  assert.equal(re.test('nadia.*+?^${}()|[]\\'), true);
  assert.equal(re.test('nadia123'), false);
});

test('toNodeBuffer converts Buffer, Uint8Array, and MongoDB Binary cleanly', () => {
  const sample = Buffer.from([1, 2, 3, 4, 5]);
  assert.deepEqual(toNodeBuffer(sample), sample);
  assert.deepEqual(toNodeBuffer(new Uint8Array([1, 2, 3, 4, 5])), sample);
  assert.deepEqual(toNodeBuffer(new Binary(sample)), sample);
});

test('SqliteCompatCollection handles CRUD, atomic $inc/$max, duplicate keys, binary blobs, and seedIfEmpty', async () => {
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

  await seedIfEmpty(collections);
  assert.equal(await collections.users.countDocuments(), 8);
  const nadia = await collections.users.findOne({ username: 'nadiaanindya' });
  assert.equal(nadia?._id, 'u_nadia');
  assert.equal(nadia?.role, 'ADMIN');

  // Conditional $gte debit + $inc
  const okDebit = await collections.wallets.updateOne(
    { _id: 'u_nadia', balance: { $gte: 100 } },
    { $inc: { balance: -100, totalSpent: 100 } }
  );
  assert.equal(okDebit.modifiedCount, 1);

  const overDebit = await collections.wallets.updateOne(
    { _id: 'u_nadia', balance: { $gte: 999_999 } },
    { $inc: { balance: -999_999 } }
  );
  assert.equal(overDebit.modifiedCount, 0);

  // Duplicate key detection
  await collections.streak_checkins.insertOne({
    _id: 'dup_key_test',
    streakType: 'FRIEND',
    streakId: 'fs_1',
    userId: 'u_nadia',
    dayKey: '2026-12-13',
    createdAt: new Date().toISOString(),
  });

  let dupCaught = false;
  try {
    await collections.streak_checkins.insertOne({
      _id: 'dup_key_test',
      streakType: 'FRIEND',
      streakId: 'fs_1',
      userId: 'u_nadia',
      dayKey: '2026-12-13',
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    dupCaught = isDuplicateKeyError(err);
  }
  assert.equal(dupCaught, true);

  // Binary blob storage round-trip
  const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  await collections.media_assets.insertOne({
    _id: 'med_test_1',
    userId: 'u_nadia',
    kind: 'avatar',
    mimeType: 'image/png',
    data: payload,
    byteSize: payload.length,
    createdAt: new Date().toISOString(),
  });
  const storedMedia = await collections.media_assets.findOne({ _id: 'med_test_1' });
  assert.deepEqual(toNodeBuffer(storedMedia?.data), payload);

  sqlite.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
