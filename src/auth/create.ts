import {
  AesGcmSecretBox,
  AssertionSigner,
  type AppConfig,
  type Logger,
  type OAuthGrantAdmin,
  type TokenManager,
} from '../core/api.js';
import type { AuthStore } from '../persistence/api.js';
import { NjuCasClient } from './cas/client.js';
import { SessionService } from './sessionService.js';

/**
 * Build the auth module from its external dependencies.
 *
 * CAS, the secret box and the assertion signer are implementation details of
 * this module; the composition root should not wire them individually.
 */
export interface AuthModuleOptions {
  config: AppConfig;
  store: AuthStore;
  tokens: TokenManager;
  oauth: OAuthGrantAdmin;
  logger: Logger;
}

export function createSessionService(options: AuthModuleOptions): SessionService {
  const { config, logger } = options;
  return new SessionService({
    config,
    store: options.store,
    cas: new NjuCasClient({
      baseUrl: config.cas.baseUrl,
      service: config.cas.service,
      dllt: config.cas.dllt,
      timeoutMs: config.cas.timeoutMs,
      userAgent: config.cas.userAgent,
      logger,
    }),
    tokens: options.tokens,
    secrets: new AesGcmSecretBox(config.masterKey),
    signer: new AssertionSigner(config.masterKey),
    logger,
    oauth: options.oauth,
  });
}
