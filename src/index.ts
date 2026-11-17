#!/usr/bin/env node
import { Logger, TokenManager, describeConfig, loadConfig } from './core/api.js';
import {
  Store,
  assertDatabaseProvisioned,
  createPool,
  pingDatabase,
  runMigrations,
} from './persistence/api.js';
import {
  KeepaliveScheduler,
  createSessionLookup,
  createSessionService,
} from './auth/api.js';
import { OAuthService } from './oauth/api.js';
import { startHttpServer, type HttpServerHandle } from './server/api.js';

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const logger = new Logger(config.logLevel);
  logger.info('nova-mcp starting', describeConfig(config));

  const pool = createPool(config, logger);
  let scheduler: KeepaliveScheduler | undefined;
  let maintenanceTimer: NodeJS.Timeout | undefined;
  let httpHandle: HttpServerHandle | undefined;
  let shuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('nova-mcp shutting down', { signal });
    try {
      if (maintenanceTimer) clearInterval(maintenanceTimer);
      await scheduler?.stop();
      await httpHandle?.close();
    } catch (error) {
      logger.warn('error during shutdown', { error });
    } finally {
      await pool.end().catch((error: unknown) => {
        logger.warn('failed to close database pool', { error });
      });
      process.exit(0);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  try {
    await pingDatabase(pool);
    if (config.autoMigrate) {
      const result = await runMigrations(pool, logger);
      logger.info('database migrations ready', {
        applied: result.applied.length,
        alreadyApplied: result.alreadyApplied,
      });
    }
    await assertDatabaseProvisioned(pool);

    const store = new Store(pool);
    const tokens = new TokenManager(config.masterKey);
    const sessionLookup = createSessionLookup(store);
    const oauth = new OAuthService({
      store,
      sessionLookup,
      tokens,
      logger,
      accessTokenTtlSeconds: config.oauth.accessTokenTtlSeconds,
      refreshTokenTtlSeconds: config.oauth.refreshTokenTtlSeconds,
      resourceServerUrl: new URL(config.http.path, config.portal.publicBaseUrl).href,
    });
    const service = createSessionService({ config, store, tokens, oauth, logger });

    const maintain = async (): Promise<void> => {
      const [agentRemoved, oauthRemoved, managedSessionsRemoved] = await Promise.all([
        service.purgeExpiredAgentSessions(),
        oauth.cleanup(),
        service.purgeExpiredManagedSessions(),
      ]);
      if (agentRemoved.sessions || agentRemoved.loginRequests) {
        logger.info('expired Agent data purged', agentRemoved);
      }
      if (oauthRemoved.codes || oauthRemoved.tokens || oauthRemoved.clients) {
        logger.info('expired OAuth data purged', oauthRemoved);
      }
      if (managedSessionsRemoved) {
        logger.info('expired managed MCP sessions purged', { count: managedSessionsRemoved });
      }
    };
    await maintain().catch((error: unknown) =>
      logger.warn('could not purge expired auth data', { error }),
    );
    maintenanceTimer = setInterval(() => {
      void maintain().catch((error: unknown) =>
        logger.warn('could not purge expired auth data', { error }),
      );
    }, 60 * 60 * 1000);
    maintenanceTimer.unref();

    if (config.keepalive.enabled) {
      const leaseSeconds = Math.max(90, Math.ceil(config.cas.timeoutMs / 1000) * 2 + 30);
      scheduler = new KeepaliveScheduler({
        store,
        service,
        logger,
        batchSize: config.keepalive.batchSize,
        tickSeconds: config.keepalive.tickSeconds,
        leaseSeconds,
      });
    }

    httpHandle = await startHttpServer({ config, service, logger, oauth });

    scheduler?.start();
    logger.info('nova-mcp ready', {
      portal: config.portal.publicBaseUrl,
      keepalive: config.keepalive.enabled,
    });
  } catch (error) {
    logger.error('startup failed', { error });
    if (maintenanceTimer) clearInterval(maintenanceTimer);
    await scheduler?.stop().catch(() => undefined);
    await httpHandle?.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
    process.exitCode = 1;
  }
}

void main();
