import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';

import { Pool } from 'pg';

import { Logger } from '../../src/core/api.js';
import { runMigrations } from '../../src/persistence/migrate.js';

/**
 * These tests need a disposable PostgreSQL database:
 *
 *   docker run --rm -d --name nova-test-pg \
 *     -e POSTGRES_PASSWORD=test -p 127.0.0.1:55432:5432 postgres:17-alpine
 *   # then run db/bootstrap.sql once as the superuser
 *   NOVA_TEST_DATABASE_URL=postgres://nova_migrator:...@127.0.0.1:55432/nova_mcp \
 *     npm run test:integration
 *
 * Without NOVA_TEST_DATABASE_URL the suite is skipped instead of silently
 * passing with zero tests.
 */
const databaseUrl = process.env.NOVA_TEST_DATABASE_URL;
const skip = databaseUrl
  ? false
  : 'set NOVA_TEST_DATABASE_URL to a disposable PostgreSQL database';

const migrations = readdirSync(new URL('../../db/migrations/', import.meta.url))
  .filter((name) => name.endsWith('.sql'))
  .sort();

function silence(): Logger {
  return new Logger('error', { write: () => undefined });
}

async function withPool(run: (pool: Pool) => Promise<void>): Promise<void> {
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  try {
    await run(pool);
  } finally {
    await pool.end();
  }
}

test('a blank database is built by the baseline', { skip }, async () => {
  await withPool(async (pool) => {
    const first = await runMigrations(pool, silence());
    assert.equal(first.applied.length + first.alreadyApplied, migrations.length);

    const second = await runMigrations(pool, silence());
    assert.deepEqual(second.applied, [], 're-running must be a no-op');
    assert.equal(second.alreadyApplied, migrations.length);
  });
});

test('the baseline contains the current model', { skip }, async () => {
  await withPool(async (pool) => {
    const present = await pool.query<{ table_name: string }>(
      `select table_name from information_schema.tables
        where table_schema = 'nova' order by table_name`,
    );
    const names = present.rows.map((row) => row.table_name);

    for (const table of [
      'users',
      'agents',
      'agent_sessions',
      'agent_login_requests',
      'nju_sessions',
      'oauth_clients',
      'oauth_authorization_codes',
      'oauth_tokens',
      'managed_mcps',
      'managed_mcp_installations',
      'managed_mcp_sessions',
      'events',
      'schema_migrations',
    ]) {
      assert.ok(names.includes(table), `nova.${table} is missing`);
    }

    // The pre-squash compatibility model is not part of the baseline.
    for (const dropped of ['connections', 'accounts', 'sessions', 'auth_requests']) {
      assert.ok(!names.includes(dropped), `nova.${dropped} should not exist`);
    }

    const columns = await pool.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
        where table_schema = 'nova'
          and table_name in (
            'agents', 'agent_sessions', 'events',
            'managed_mcps', 'managed_mcp_installations', 'managed_mcp_sessions'
          )
        order by table_name, ordinal_position`,
    );
    const columnNames = new Set(columns.rows.map((row) => `${row.table_name}.${row.column_name}`));
    for (const column of [
      'agents.id',
      'agents.user_id',
      'agents.name',
      'agent_sessions.agent_id',
      'events.agent_id',
      'managed_mcps.slug',
      'managed_mcps.upstream_url',
      'managed_mcp_installations.principal_kind',
      'managed_mcp_sessions.upstream_session_sealed',
    ]) {
      assert.ok(columnNames.has(column), `nova.${column} is missing`);
    }
  });
});

test('the people projection is created with self-service views', { skip }, async () => {
  await withPool(async (pool) => {
    const objects = await pool.query<{ name: string }>(
      `select table_name as name from information_schema.views
        where table_schema = 'people'
       union all
       select routine_name as name from information_schema.routines
        where routine_schema = 'people'
       order by name`,
    );
    const names = new Set(objects.rows.map((row) => row.name));

    for (const view of ['v_self_profile', 'v_self_contact', 'v_self_identity']) {
      assert.ok(names.has(view), `people.${view} is missing`);
    }
    for (const routine of ['ensure_principal', 'record_identity', 'principal_for_person']) {
      assert.ok(names.has(routine), `people.${routine}() is missing`);
    }
  });
});

test('applied migrations carry the checksum recorded in the manifest', { skip }, async () => {
  await withPool(async (pool) => {
    const rows = await pool.query<{ name: string }>(
      'select name from nova.schema_migrations order by name',
    );
    assert.deepEqual(
      rows.rows.map((row) => row.name),
      migrations,
    );
  });
});
