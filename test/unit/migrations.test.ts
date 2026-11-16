import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

/**
 * Applied migrations are pinned by SHA-256 in `nova.schema_migrations`
 * (src/persistence/migrate.ts). Editing one after it has run makes the next
 * server start fail with "Migration … was modified after being applied".
 *
 * This snapshot is the local tripwire for that rule: an agent may add
 * `012_*.sql`, but it must never rewrite an existing file. Adding a migration
 * means appending its checksum here, which also forces a conscious review.
 *
 * Historical migrations contain backfills for v0.1/v0.2 installs. On a fresh
 * database they match zero rows, which is expected and harmless; do not
 * "simplify" them away.
 */
const MIGRATIONS: Readonly<Record<string, string>> = {
  '001_init.sql': 'e5521c67f45a24bd3691d6293a1fbcecdd4c74b5c9d1d3f9b018779d8931d32e',
  '002_live_session_uniqueness.sql': '52eb415aa0619cb5d636d59b0d8ad41e92c31df4c218638212c5261e961a52b7',
  '003_multitenant.sql': '2a62920d2463986685c1a94e2f97a9dc2c5aa4d146c92b51750b7ee9234fa8ea',
  '004_auth_request_processing.sql': '994525b3bb7ed842b234c6068a7c823b31904fb218197fcd9439f834c3d8bee1',
  '005_events_network_metadata.sql': '18510113f8a24cd470e9f2f4abc7c84cc6d0a49b965aae5d0a04d375dfb81481',
  '006_converge.sql': '51aa146f76254f021569e25a1c23af7725e62d7e17689f7e69d530480d351a3d',
  '007_agent_sessions.sql': '529fad7c6119a425216ea846816c18517edd2a7705d909d768d69595948c966f',
  '008_oauth.sql': '5509cc41c5dadc2cae9920a15a92cc654a51c95505cab4a7c4223ef3b599492e',
  '009_remove_legacy.sql': 'ff0d78787a35bf20ce19cc13f085ae995a9c5b1df0d4895daaeca6242291c9b9',
  '010_people.sql': '0b86d1d389f179e97414a64f3c529fb3e4ec3de1fe84401599fdf2aff2a8c636',
  '011_people_self_access.sql': 'ea4208998d01b2ee88a8c9745d4db9392022232f991318cad08ad51bf4c3a9d5',
};

const migrationsDir = new URL('../../db/migrations/', import.meta.url);
const files = readdirSync(migrationsDir)
  .filter((name) => name.endsWith('.sql'))
  .sort();

test('the migration set matches the reviewed snapshot', () => {
  assert.deepEqual(files, Object.keys(MIGRATIONS).sort());
});

test('applied migrations are byte-identical to the pinned checksums', () => {
  for (const [name, expected] of Object.entries(MIGRATIONS)) {
    const sql = readFileSync(new URL(name, migrationsDir), 'utf8');
    const actual = createHash('sha256').update(sql, 'utf8').digest('hex');
    assert.equal(actual, expected, `${name} changed after it was applied; add a new migration instead`);
  }
});

test('migrations are numbered contiguously so ordering is unambiguous', () => {
  files.forEach((name, index) => {
    const prefix = Number.parseInt(name.slice(0, 3), 10);
    assert.equal(Number.isInteger(prefix), true, `${name} must start with a three-digit number`);
    assert.equal(prefix, index + 1, `${name} should be ${String(index + 1).padStart(3, '0')}`);
    assert.match(name, /^\d{3}_[a-z0-9_]+\.sql$/, `${name} must be lower_snake_case`);
  });
});

test('no migration is empty', () => {
  for (const name of files) {
    const sql = readFileSync(new URL(name, migrationsDir), 'utf8').trim();
    assert.ok(sql.length > 0, `${name} is empty`);
  }
});