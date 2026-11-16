import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { NovaError, type Logger } from '../core/api.js';

const LOCK_ID = 762_301_001;

export interface MigrationOptions {
  migrationsDir?: string;
}

export interface MigrationResult {
  applied: string[];
  alreadyApplied: number;
}

/**
 * Apply plain-SQL migrations in filename order. A session-level advisory lock
 * makes concurrent server starts safe. Checksums prevent silently editing an
 * already-applied migration.
 */
export async function runMigrations(
  pool: Pool,
  logger: Logger,
  options: MigrationOptions = {},
): Promise<MigrationResult> {
  const dir = options.migrationsDir ?? join(packageRoot(), 'db', 'migrations');
  let files: string[];
  try {
    files = readdirSync(dir)
      .filter((name) => name.endsWith('.sql'))
      .sort();
  } catch (error) {
    throw new NovaError('DB_MIGRATION_FAILED', `Cannot read migrations directory ${dir}.`, {
      cause: error,
    });
  }
  if (files.length === 0) {
    throw new NovaError('DB_MIGRATION_FAILED', `No .sql migrations found in ${dir}.`);
  }

  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query('select pg_advisory_lock($1)', [LOCK_ID]);
    await client.query('create schema if not exists nova');
    await client.query(`
      create table if not exists nova.schema_migrations (
        name text primary key,
        checksum text not null,
        applied_at timestamptz not null default now()
      )
    `);

    const existingResult = await client.query<{ name: string; checksum: string }>(
      'select name, checksum from nova.schema_migrations',
    );
    const existing = new Map(existingResult.rows.map((row) => [row.name, row.checksum]));

    for (const file of files) {
      const sql = readFileSync(join(dir, file), 'utf8');
      const checksum = createHash('sha256').update(sql, 'utf8').digest('hex');
      const previous = existing.get(file);
      if (previous !== undefined) {
        if (previous !== checksum) {
          throw new NovaError(
            'DB_MIGRATION_FAILED',
            `Migration ${file} was modified after being applied. Create a new migration instead.`,
          );
        }
        continue;
      }

      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into nova.schema_migrations (name, checksum) values ($1, $2)', [
          file,
          checksum,
        ]);
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        const details = databaseErrorDetails(error);
        throw new NovaError('DB_MIGRATION_FAILED', `Migration ${file} failed.`, {
          cause: error,
          ...(details === undefined ? {} : { details }),
        });
      }
      applied.push(file);
      logger.info('migration applied', { migration: file });
    }

    return { applied, alreadyApplied: files.length - applied.length };
  } catch (error) {
    if (error instanceof NovaError) throw error;
    throw new NovaError('DB_MIGRATION_FAILED', 'Database migration failed.', { cause: error });
  } finally {
    try {
      await client.query('select pg_advisory_unlock($1)', [LOCK_ID]);
    } catch {
      // The lock is released when the connection closes anyway.
    }
    client.release();
  }
}

/**
 * Keep database error metadata that helps operators diagnose a failed
 * migration. Do not include SQL text or row values: they can contain account
 * identifiers or secrets.
 */
function databaseErrorDetails(error: unknown): Record<string, string> | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const record = error as Record<string, unknown>;
  const details: Record<string, string> = {};
  for (const key of ['code', 'severity', 'schema', 'table', 'column', 'constraint', 'routine']) {
    const value = record[key];
    if (typeof value === 'string' && value.length <= 120) details[key] = value;
  }
  return Object.keys(details).length > 0 ? details : undefined;
}

/** Resolve the package root regardless of whether we run from src/ or dist/. */
function packageRoot(): string {
  return fileURLToPath(new URL('../../', import.meta.url));
}
