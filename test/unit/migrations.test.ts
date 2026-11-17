import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

/**
 * A fresh install starts from one consolidated baseline and then applies the
 * migrations appended since the squash. The SHA-256 snapshot below is the
 * tripwire for accidental edits: once a file has been applied to a real
 * database, append a new migration instead of rewriting it.
 *
 * The pre-squash 002-011 chain was intentionally removed. It had no upgrade
 * path and is not part of a fresh install; the current 002_managed_mcp.sql is a
 * new migration in the squashed chain.
 */
const MIGRATIONS: Readonly<Record<string, string>> = {
  '001_init.sql': '42bf9c74f70fb5a82632d338b10895ab03cb270f49866fb1492765cba3da6263',
  '002_managed_mcp.sql': 'ed7d70f4af4bffd6725c3d8aaef3f8dd935ccbea9f911e66f0db03efd1c86210',
};

const migrationsDir = new URL('../../db/migrations/', import.meta.url);
const files = readdirSync(migrationsDir)
  .filter((name) => name.endsWith('.sql'))
  .sort();

test('the baseline set matches the reviewed snapshot', () => {
  assert.deepEqual(files, Object.keys(MIGRATIONS).sort());
});

test('the baseline is byte-identical to the pinned checksum', () => {
  for (const [name, expected] of Object.entries(MIGRATIONS)) {
    const sql = readFileSync(new URL(name, migrationsDir), 'utf8');
    const actual = createHash('sha256').update(sql, 'utf8').digest('hex');
    assert.equal(actual, expected, `${name} changed after review; add a new migration instead`);
  }
});

test('the baseline follows the numeric naming convention', () => {
  files.forEach((name, index) => {
    const prefix = Number.parseInt(name.slice(0, 3), 10);
    assert.equal(Number.isInteger(prefix), true, `${name} must start with a three-digit number`);
    assert.equal(prefix, index + 1, `${name} should be ${String(index + 1).padStart(3, '0')}`);
    assert.match(name, /^\d{3}_[a-z0-9_]+\.sql$/, `${name} must be lower_snake_case`);
  });
});

test('the baseline is not empty', () => {
  for (const name of files) {
    const sql = readFileSync(new URL(name, migrationsDir), 'utf8').trim();
    assert.ok(sql.length > 0, `${name} is empty`);
  }
});