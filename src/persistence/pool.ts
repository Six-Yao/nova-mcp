import pg from 'pg';
import type { Pool, PoolClient } from 'pg';
import type { DatabaseConfig, Logger } from '../core/api.js';

const { Pool: PgPool } = pg;

export function createPool(config: DatabaseConfig, logger: Logger): Pool {
  const pool = new PgPool({
    connectionString: config.databaseUrl,
    max: config.databasePoolMax,
    ssl: config.databaseSsl,
    application_name: 'nova-mcp',
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    maxUses: 5_000,
  });

  pool.on('error', (error) => {
    logger.error('idle database client error', { error });
  });

  return pool;
}

export async function pingDatabase(pool: Pool): Promise<void> {
  await pool.query('select 1');
}

export async function withTransaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (error) {
    try {
      await client.query('rollback');
    } catch {
      // Preserve the original error.
    }
    throw error;
  } finally {
    client.release();
  }
}
