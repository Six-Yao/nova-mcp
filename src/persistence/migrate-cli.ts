import { loadDatabaseConfig } from '../core/api.js';
import { createPool, pingDatabase } from './pool.js';
import { runMigrations } from './migrate.js';
import { Logger, isNovaError } from '../core/api.js';

const config = loadDatabaseConfig();
const logger = new Logger(config.logLevel);
const pool = createPool(config, logger);

try {
  await pingDatabase(pool);
  const result = await runMigrations(pool, logger);
  logger.info('migrations complete', {
    applied: result.applied.length,
    alreadyApplied: result.alreadyApplied,
  });
} catch (error) {
  const details =
    isNovaError(error) && error.code === 'DB_MIGRATION_FAILED' ? error.details : undefined;
  logger.error('migration command failed', {
    error,
    ...(details === undefined ? {} : { details }),
  });
  process.exitCode = 1;
} finally {
  await pool.end();
}
