import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
import type { CollectionLike, CursorLike, FindQueryOptions } from './types';

function applyProjection<T extends Record<string, unknown>>(
  doc: T,
  projection?: Record<string, 0 | 1>
): T {
  if (!projection) return doc;
  const entries = Object.entries(projection);
  if (entries.length === 0) return doc;

  const hasIncludes = entries.some(([k, v]) => k !== '_id' && v === 1);
  if (hasIncludes) {
    const out: Record<string, unknown> = {};
    if (projection._id !== 0 && '_id' in doc) {
      out._id = doc._id;
    }
    for (const [key, flag] of entries) {
      if (flag === 1 && key in doc) {
        out[key] = doc[key];
      }
    }
    return out as T;
  }

  const out: Record<string, unknown> = { ...doc };
  for (const [key, flag] of entries) {
    if (flag === 0) {
      delete out[key];
    }
  }
  return out as T;
}

const require = createRequire(import.meta.url);

function matchesCondition(value: unknown, condition: unknown): boolean {
  if (
    condition === null ||
    typeof condition !== 'object' ||
    Array.isArray(condition) ||
    condition instanceof RegExp
  ) {
    if (condition instanceof RegExp) {
      return typeof value === 'string' && condition.test(value);
    }
    return value === condition;
  }

  const ops = condition as Record<string, unknown>;
  const opKeys = Object.keys(ops);
  if (opKeys.length === 0 || !opKeys.some((k) => k.startsWith('$'))) {
    return JSON.stringify(value) === JSON.stringify(condition);
  }

  for (const [op, target] of Object.entries(ops)) {
    if (op === '$eq') {
      if (value !== target) return false;
    } else if (op === '$ne') {
      if (value === target) return false;
    } else if (op === '$in') {
      if (!Array.isArray(target) || !target.includes(value)) return false;
    } else if (op === '$nin') {
      if (!Array.isArray(target) || target.includes(value)) return false;
    } else if (op === '$gt') {
      if (value == null || (value as number | string) <= (target as number | string)) return false;
    } else if (op === '$gte') {
      if (value == null || (value as number | string) < (target as number | string)) return false;
    } else if (op === '$lt') {
      if (value == null || (value as number | string) >= (target as number | string)) return false;
    } else if (op === '$lte') {
      if (value == null || (value as number | string) > (target as number | string)) return false;
    } else if (op === '$exists') {
      const exists = value !== undefined;
      if (Boolean(target) !== exists) return false;
    } else if (op === '$regex') {
      if (typeof value !== 'string') return false;
      const flags = typeof ops.$options === 'string' ? ops.$options : '';
      const regex = target instanceof RegExp ? target : new RegExp(String(target), flags);
      if (!regex.test(value)) return false;
    } else if (op === '$options') {
      // handled together with $regex
    }
  }
  return true;
}

export function matchesFilter<T extends Record<string, unknown>>(
  doc: T,
  filter: Record<string, unknown> = {}
): boolean {
  for (const [key, cond] of Object.entries(filter)) {
    if (key === '$and' && Array.isArray(cond)) {
      if (!cond.every((sub) => matchesFilter(doc, sub as Record<string, unknown>))) return false;
      continue;
    }
    if (key === '$or' && Array.isArray(cond)) {
      if (!cond.some((sub) => matchesFilter(doc, sub as Record<string, unknown>))) return false;
      continue;
    }
    if (!matchesCondition(doc[key], cond)) return false;
  }
  return true;
}

function applyUpdate<T extends Record<string, unknown>>(
  doc: T,
  update: Record<string, unknown>,
  isInsert = false
): T {
  const next = { ...doc } as Record<string, unknown>;

  if (update.$set && typeof update.$set === 'object') {
    for (const [k, v] of Object.entries(update.$set as Record<string, unknown>)) {
      next[k] = v;
    }
  }
  if (isInsert && update.$setOnInsert && typeof update.$setOnInsert === 'object') {
    for (const [k, v] of Object.entries(update.$setOnInsert as Record<string, unknown>)) {
      next[k] = v;
    }
  }
  if (update.$inc && typeof update.$inc === 'object') {
    for (const [k, v] of Object.entries(update.$inc as Record<string, number>)) {
      next[k] = Number(next[k] ?? 0) + Number(v);
    }
  }
  if (update.$max && typeof update.$max === 'object') {
    for (const [k, v] of Object.entries(update.$max as Record<string, number>)) {
      const current = next[k];
      if (current === undefined || current === null || (v as number) > (current as number)) {
        next[k] = v;
      }
    }
  }
  if (update.$unset && typeof update.$unset === 'object') {
    for (const k of Object.keys(update.$unset as Record<string, unknown>)) {
      delete next[k];
    }
  }

  return next as T;
}

function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  return String(a).localeCompare(String(b));
}

function makeDuplicateKeyError(message: string): Error & { code: number } {
  const err = new Error(message) as Error & { code: number };
  err.code = 11000;
  return err;
}

export class SqliteCompatCollection<T extends { _id: string }> implements CollectionLike<T> {
  constructor(
    private readonly db: DatabaseSyncType,
    private readonly name: string
  ) {}

  private serializeDoc(doc: T): { json: string; blob: Uint8Array | null } {
    const rec = doc as Record<string, unknown>;
    if (rec.data instanceof Uint8Array || Buffer.isBuffer(rec.data)) {
      const { data, ...rest } = rec;
      return {
        json: JSON.stringify(rest),
        blob: new Uint8Array(data as Uint8Array),
      };
    }
    return { json: JSON.stringify(doc), blob: null };
  }

  private hydrateRow(row: { doc_json: string; blob_data: Uint8Array | null }): T {
    const parsed = JSON.parse(row.doc_json) as Record<string, unknown>;
    if (row.blob_data) {
      parsed.data = Buffer.from(row.blob_data);
    }
    return parsed as T;
  }

  private readAllRows(filter: Record<string, unknown> = {}): T[] {
    if (typeof filter._id === 'string' && Object.keys(filter).length === 1) {
      const row = this.db
        .prepare('SELECT doc_json, blob_data FROM mongo_compat_docs WHERE collection = ? AND id = ?')
        .get(this.name, filter._id) as { doc_json: string; blob_data: Uint8Array | null } | undefined;
      return row ? [this.hydrateRow(row)] : [];
    }

    const rows = this.db
      .prepare('SELECT doc_json, blob_data FROM mongo_compat_docs WHERE collection = ?')
      .all(this.name) as { doc_json: string; blob_data: Uint8Array | null }[];
    const out: T[] = [];
    for (const r of rows) {
      const doc = this.hydrateRow(r);
      if (matchesFilter(doc as unknown as Record<string, unknown>, filter)) {
        out.push(doc);
      }
    }
    return out;
  }

  async findOne(filter: Record<string, unknown>, options?: FindQueryOptions): Promise<T | null> {
    const items = this.readAllRows(filter);
    const first = items[0];
    if (!first) return null;
    return options?.projection
      ? (applyProjection(first as unknown as Record<string, unknown>, options.projection) as T)
      : first;
  }

  find(filter: Record<string, unknown> = {}, options?: FindQueryOptions): CursorLike<T> {
    let sortSpec: Record<string, 1 | -1> | null = null;
    let limitCount: number | null = null;
    const readAll = () => this.readAllRows(filter);

    const cursor: CursorLike<T> = {
      sort(spec: Record<string, 1 | -1>) {
        sortSpec = spec;
        return cursor;
      },
      limit(n: number) {
        limitCount = n;
        return cursor;
      },
      async toArray() {
        let items = readAll();
        if (sortSpec) {
          const entries = Object.entries(sortSpec);
          items = [...items].sort((a, b) => {
            for (const [field, dir] of entries) {
              const cmp = compareValues(
                (a as Record<string, unknown>)[field],
                (b as Record<string, unknown>)[field]
              );
              if (cmp !== 0) return cmp * dir;
            }
            return 0;
          });
        }
        if (limitCount !== null) {
          items = items.slice(0, Math.max(0, limitCount));
        }
        if (options?.projection) {
          return items.map(
            (item) =>
              applyProjection(
                item as unknown as Record<string, unknown>,
                options.projection
              ) as T
          );
        }
        return items;
      },
    };
    return cursor;
  }

  async insertOne(doc: T): Promise<{ insertedId: string }> {
    const existing = this.db
      .prepare('SELECT 1 FROM mongo_compat_docs WHERE collection = ? AND id = ?')
      .get(this.name, doc._id);
    if (existing) {
      throw makeDuplicateKeyError(`E11000 duplicate key error in ${this.name}: _id=${doc._id}`);
    }
    const { json, blob } = this.serializeDoc(doc);
    this.db
      .prepare(
        'INSERT INTO mongo_compat_docs (collection, id, doc_json, blob_data) VALUES (?, ?, ?, ?)'
      )
      .run(this.name, doc._id, json, blob);
    return { insertedId: doc._id };
  }

  async insertMany(docs: T[]): Promise<{ insertedCount: number }> {
    if (docs.length === 0) return { insertedCount: 0 };
    const stmt = this.db.prepare(
      'INSERT INTO mongo_compat_docs (collection, id, doc_json, blob_data) VALUES (?, ?, ?, ?)'
    );
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      for (const doc of docs) {
        const { json, blob } = this.serializeDoc(doc);
        stmt.run(this.name, doc._id, json, blob);
      }
      this.db.exec('COMMIT;');
      return { insertedCount: docs.length };
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  async updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: { upsert?: boolean }
  ): Promise<{ matchedCount: number; modifiedCount: number; upsertedCount: number }> {
    const found = this.readAllRows(filter)[0];
    if (!found) {
      if (options?.upsert) {
        const base: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(filter)) {
          if (!k.startsWith('$') && (typeof v !== 'object' || v === null)) {
            base[k] = v;
          }
        }
        const created = applyUpdate(base, update, true) as T;
        await this.insertOne(created);
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
      }
      return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
    }

    const updated = applyUpdate(found as unknown as Record<string, unknown>, update, false) as T;
    const { json, blob } = this.serializeDoc(updated);
    this.db
      .prepare('UPDATE mongo_compat_docs SET doc_json = ?, blob_data = ? WHERE collection = ? AND id = ?')
      .run(json, blob, this.name, found._id);
    return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
  }

  async updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>
  ): Promise<{ matchedCount: number; modifiedCount: number }> {
    const items = this.readAllRows(filter);
    for (const item of items) {
      const updated = applyUpdate(item as unknown as Record<string, unknown>, update, false) as T;
      const { json, blob } = this.serializeDoc(updated);
      this.db
        .prepare('UPDATE mongo_compat_docs SET doc_json = ?, blob_data = ? WHERE collection = ? AND id = ?')
        .run(json, blob, this.name, item._id);
    }
    return { matchedCount: items.length, modifiedCount: items.length };
  }

  async deleteOne(filter: Record<string, unknown>): Promise<{ deletedCount: number }> {
    const found = this.readAllRows(filter)[0];
    if (!found) return { deletedCount: 0 };
    this.db
      .prepare('DELETE FROM mongo_compat_docs WHERE collection = ? AND id = ?')
      .run(this.name, found._id);
    return { deletedCount: 1 };
  }

  async deleteMany(filter: Record<string, unknown>): Promise<{ deletedCount: number }> {
    const items = this.readAllRows(filter);
    for (const item of items) {
      this.db
        .prepare('DELETE FROM mongo_compat_docs WHERE collection = ? AND id = ?')
        .run(this.name, item._id);
    }
    return { deletedCount: items.length };
  }

  async countDocuments(filter: Record<string, unknown> = {}): Promise<number> {
    return this.readAllRows(filter).length;
  }

  async createIndex(): Promise<string> {
    return 'sqlite_compat_idx';
  }
}

export function openSqliteCompatDatabase(customPath?: string): DatabaseSyncType {
  const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
  const defaultDbPath = process.env.VERCEL
    ? '/tmp/npost.db'
    : path.resolve(process.cwd(), 'data', 'npost.db');
  const dbPath = customPath || process.env.DATABASE_PATH || defaultDbPath;
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS mongo_compat_docs (
      collection TEXT NOT NULL,
      id TEXT NOT NULL,
      doc_json TEXT NOT NULL,
      blob_data BLOB,
      PRIMARY KEY (collection, id)
    );
    CREATE INDEX IF NOT EXISTS idx_mongo_compat_collection ON mongo_compat_docs(collection);
  `);
  return db;
}
