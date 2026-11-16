import { randomUUID } from 'node:crypto';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidScopeError,
  InvalidTargetError,
  InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type {
  AuthContext,
  Logger,
  SessionLookup,
  UserStatus,
} from '../core/api.js';
import { isLoopbackHost, NovaError, TokenManager } from '../core/api.js';
import type {
  FoundOAuthToken,
  OAuthClientRecord,
  OAuthStore,
  OAuthTokenRecord,
} from '../persistence/api.js';

const AUTHORIZATION_CODE_TTL_MS = 5 * 60 * 1000;
const MAX_REDIRECT_URIS = 10;
const MAX_REDIRECT_URI_LENGTH = 2048;
const MAX_RESOURCE_LENGTH = 2048;
const MAX_SCOPES = 20;
const MAX_SCOPE_LENGTH = 100;
export const OAUTH_SCOPES = ['mcp'] as const;
const DEFAULT_SCOPE = OAUTH_SCOPES[0];
const SUPPORTED_SCOPES = new Set<string>(OAUTH_SCOPES);
const SUPPORTED_GRANT_TYPES = new Set(['authorization_code', 'refresh_token']);
const SUPPORTED_RESPONSE_TYPES = new Set(['code']);

export interface OAuthUser {
  id: string;
  status: UserStatus;
}

/** Persistence-shaped token command; only this module constructs it. */
interface OAuthTokenInput {
  tokenHash: Buffer;
  tokenType: 'access' | 'refresh';
  clientId: string;
  userId: string;
  scopes: string[];
  resource: string | null;
  expiresAt: Date;
}

export interface OAuthServiceOptions {
  store: OAuthStore;
  sessionLookup: SessionLookup;
  tokens: TokenManager;
  logger: Logger;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  /** Exact canonical URL of this MCP resource, used as the OAuth audience. */
  resourceServerUrl: string;
}

/**
 * OAuth authorization-server domain logic. It deliberately has no dependency
 * on the portal or on Express; the provider adapter supplies the browser user.
 *
 * Tokens are opaque 256-bit random values. Only keyed HMAC hashes are stored,
 * using the same token hashing as Agent sessions and login states.
 */
export class OAuthService {
  readonly clientsStore: OAuthRegisteredClientsStore;
  private readonly store: OAuthStore;
  private readonly sessionLookup: SessionLookup;
  private readonly tokens: TokenManager;
  private readonly logger: Logger;
  private readonly accessTokenTtlSeconds: number;
  private readonly refreshTokenTtlSeconds: number;
  readonly resourceServerUrl: string;

  constructor(options: OAuthServiceOptions) {
    this.store = options.store;
    this.sessionLookup = options.sessionLookup;
    this.tokens = options.tokens;
    this.logger = options.logger;
    this.accessTokenTtlSeconds = options.accessTokenTtlSeconds;
    this.refreshTokenTtlSeconds = options.refreshTokenTtlSeconds;
    this.resourceServerUrl = options.resourceServerUrl;
    this.clientsStore = {
      getClient: (clientId) => this.getClient(clientId),
      registerClient: (client) => this.registerClient(client),
    };
  }

  async getUser(userId: string): Promise<OAuthUser | null> {
    const user = await this.store.getUser(userId);
    return user ? { id: user.id, status: user.status } : null;
  }

  async createAuthorizationCode(input: {
    clientId: string;
    userId: string;
    redirectUri: string;
    codeChallenge: string;
    scopes: string[];
    resource: string | null;
  }): Promise<string> {
    const code = this.tokens.generateOAuthCode();
    await this.store.createOAuthAuthorizationCode({
      codeHash: code.hash,
      clientId: input.clientId,
      userId: input.userId,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      scopes: normalizeScopes(input.scopes),
      resource: this.normalizeResource(input.resource),
      expiresAt: new Date(Date.now() + AUTHORIZATION_CODE_TTL_MS),
    });
    return code.raw;
  }

  async challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
  ): Promise<string> {
    const row = await this.store.findOAuthAuthorizationCodeByHash(
      this.tokens.hash(authorizationCode),
      client.client_id,
    );
    if (!row) throw new InvalidGrantError('Invalid or expired authorization code.');
    return row.code_challenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier: string | undefined,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    if (!redirectUri) {
      throw new InvalidGrantError('redirect_uri is required.');
    }
    const row = await this.store.consumeOAuthAuthorizationCode({
      codeHash: this.tokens.hash(authorizationCode),
      clientId: client.client_id,
      redirectUri,
    });
    if (!row) throw new InvalidGrantError('Invalid or expired authorization code.');
    if (!(await this.sessionLookup.hasActiveSession(row.user_id))) {
      throw new InvalidGrantError('The NJU session has expired; re-authorize.');
    }
    const resolvedResource = this.resolveResource(row.resource, resource);
    return this.issueTokenPair(
      row.user_id,
      client.client_id,
      row.scopes,
      resolvedResource,
    );
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL,
  ): Promise<OAuthTokens> {
    const found = await this.store.findOAuthRefreshTokenByHash(this.tokens.hash(refreshToken));
    if (!found || found.token.client_id !== client.client_id) {
      throw new InvalidGrantError('Invalid or expired refresh token.');
    }
    if (!(await this.sessionLookup.hasActiveSession(found.user.id))) {
      throw new InvalidGrantError('The NJU session has expired; re-authorize.');
    }
    const token = found.token;
    const resolvedScopes =
      scopes === undefined || scopes.length === 0
        ? token.scopes
        : narrowScopes(scopes, token.scopes);
    const resolvedResource = this.resolveResource(token.resource, resource);
    const pair = this.makeTokenPair(
      found.user.id,
      client.client_id,
      resolvedScopes,
      resolvedResource,
    );
    const rotated = await this.store.rotateOAuthRefreshToken({
      oldTokenId: token.id,
      access: pair.access,
      refresh: pair.refresh,
    });
    if (!rotated) throw new InvalidGrantError('Refresh token was already used.');
    return pair.response;
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const found = await this.findAccessToken(token);
    if (!(await this.sessionLookup.hasActiveSession(found.user.id))) {
      throw new InvalidTokenError('NJU session is no longer active.');
    }
    this.touch(found.token);
    return {
      token,
      clientId: found.token.client_id,
      scopes: found.token.scopes,
      expiresAt: Math.floor(found.token.expires_at.getTime() / 1000),
      ...(found.token.resource ? { resource: new URL(found.token.resource) } : {}),
      extra: { userId: found.user.id },
    };
  }

  /** Resolve an OAuth access token to the same context shape as other auth methods. */
  async authenticate(token: string): Promise<AuthContext> {
    let found: FoundOAuthToken;
    try {
      found = await this.findAccessToken(token);
    } catch (error) {
      if (error instanceof InvalidTokenError) {
        throw new NovaError('AUTH_REQUIRED', 'OAuth 访问令牌无效或已过期。', { cause: error });
      }
      throw error;
    }
    if (!(await this.sessionLookup.hasActiveSession(found.user.id))) {
      throw new NovaError('AUTH_REQUIRED', '南京大学登录已失效，请重新完成 OAuth 授权。');
    }
    this.touch(found.token);
    this.touchClient(found.token.client_id);
    return {
      user: found.user,
      agentSession: null,
      method: 'oauth',
      oauthClientId: found.token.client_id,
    };
  }

  async revokeToken(
    client: OAuthClientInformationFull,
    request: OAuthTokenRevocationRequest,
  ): Promise<void> {
    if (!request.token) return;
    await this.store.revokeOAuthTokenByHash(this.tokens.hash(request.token), client.client_id);
  }

  async revokeForUser(userId: string): Promise<number> {
    return this.store.revokeOAuthTokensForUser(userId);
  }

  async countGrants(userId: string): Promise<number> {
    return this.store.countOAuthGrants(userId);
  }

  async cleanup(
    graceSeconds = 24 * 60 * 60,
  ): Promise<{ codes: number; tokens: number; clients: number }> {
    return this.store.deleteExpiredOAuthArtifacts(graceSeconds);
  }

  private async getClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
    if (!isSafeClientId(clientId)) return undefined;
    const row = await this.store.getOAuthClient(clientId);
    return row ? toClient(row) : undefined;
  }

  private async registerClient(
    input: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>,
  ): Promise<OAuthClientInformationFull> {
    // DCR clients do not choose their own identifier; the server issues it.
    // This authorization server issues public clients only. Reject an explicit
    // secret-based method instead of silently downgrading it and returning a
    // client that would then fail at the token endpoint.
    if (
      input.token_endpoint_auth_method !== undefined &&
      input.token_endpoint_auth_method !== 'none'
    ) {
      throw new InvalidClientMetadataError(
        'Only public clients with token_endpoint_auth_method=none are supported.',
      );
    }
    const clientId = randomUUID();
    const redirectUris = validateRedirectUris(input.redirect_uris);
    const grantTypes = normalizeGrantTypes(input.grant_types);
    const responseTypes = normalizeResponseTypes(input.response_types);
    const clientName = normalizeClientName(input.client_name);
    const metadata = clientMetadata(input, grantTypes, responseTypes, clientName);

    const row = await this.store.createOAuthClient({
      clientId,
      clientName,
      redirectUris,
      grantTypes,
      responseTypes,
      tokenEndpointAuthMethod: 'none',
      metadata,
    });
    this.logger.info('OAuth client registered', {
      clientId,
      clientName,
      redirectHosts: redirectUris.map(redirectHost),
      grantTypes,
    });
    return toClient(row);
  }

  private async findAccessToken(token: string): Promise<FoundOAuthToken> {
    const found = await this.store.findOAuthAccessTokenByHash(this.tokens.hash(token));
    if (!found) throw new InvalidTokenError('Invalid or expired access token.');
    return found;
  }

  private async issueTokenPair(
    userId: string,
    clientId: string,
    scopes: string[],
    resource: string | null,
  ): Promise<OAuthTokens> {
    const pair = this.makeTokenPair(userId, clientId, scopes, resource);
    await this.store.createOAuthTokenPair(pair.access, pair.refresh);
    return pair.response;
  }

  private makeTokenPair(
    userId: string,
    clientId: string,
    scopes: string[],
    resource: string | null,
  ): {
    access: OAuthTokenInput;
    refresh: OAuthTokenInput;
    response: OAuthTokens;
  } {
    const access = this.tokens.generateOAuthAccessToken();
    const refresh = this.tokens.generateOAuthRefreshToken();
    const now = Date.now();
    const accessExpiresAt = new Date(now + this.accessTokenTtlSeconds * 1000);
    const refreshExpiresAt = new Date(now + this.refreshTokenTtlSeconds * 1000);
    const cleanScopes = normalizeScopes(scopes);
    return {
      access: {
        tokenHash: access.hash,
        tokenType: 'access',
        clientId,
        userId,
        scopes: cleanScopes,
        resource,
        expiresAt: accessExpiresAt,
      },
      refresh: {
        tokenHash: refresh.hash,
        tokenType: 'refresh',
        clientId,
        userId,
        scopes: cleanScopes,
        resource,
        expiresAt: refreshExpiresAt,
      },
      response: {
        access_token: access.raw,
        token_type: 'Bearer',
        expires_in: this.accessTokenTtlSeconds,
        refresh_token: refresh.raw,
        ...(cleanScopes.length > 0 ? { scope: cleanScopes.join(' ') } : {}),
      },
    };
  }

  private touch(token: OAuthTokenRecord): void {
    void this.store.touchOAuthToken(token.id).catch((error: unknown) => {
      this.logger.warn('could not update OAuth token usage', { error });
    });
  }

  private touchClient(clientId: string): void {
    void this.store.touchOAuthClient(clientId).catch((error: unknown) => {
      this.logger.warn('could not update OAuth client usage', { error });
    });
  }

  private normalizeResource(resource: string | null): string | null {
    if (!resource) return null;
    if (resource.length > MAX_RESOURCE_LENGTH) {
      throw new InvalidTargetError('resource is too long.');
    }
    if (resource !== this.resourceServerUrl) {
      throw new InvalidTargetError(
        `resource must identify this MCP server (${this.resourceServerUrl}); ` +
          'configure the full MCP endpoint URL, not the portal origin.',
      );
    }
    return resource;
  }

  private resolveResource(stored: string | null, requested: URL | undefined): string | null {
    if (!requested) return stored;
    const target = this.normalizeResource(requested.href);
    if (stored && stored !== target) {
      throw new InvalidTargetError('resource does not match the authorization grant.');
    }
    return target;
  }
}

function isSafeClientId(value: string): boolean {
  return value.length >= 1 && value.length <= 200 && /^[\x21-\x7e]+$/.test(value);
}

function toClient(row: OAuthClientRecord): OAuthClientInformationFull {
  const metadata = row.metadata as Partial<OAuthClientInformationFull>;
  return {
    ...metadata,
    client_id: row.client_id,
    ...(row.client_name ? { client_name: row.client_name } : {}),
    redirect_uris: row.redirect_uris,
    grant_types: row.grant_types,
    response_types: row.response_types,
    token_endpoint_auth_method: 'none',
  };
}

function normalizeClientName(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > 200) {
    throw new InvalidClientMetadataError('client_name must be at most 200 characters.');
  }
  return trimmed;
}

function validateRedirectUris(values: unknown): string[] {
  if (!Array.isArray(values) || values.length === 0) {
    throw new InvalidClientMetadataError('redirect_uris must contain at least one URI.');
  }
  if (values.length > MAX_REDIRECT_URIS) {
    throw new InvalidClientMetadataError(`At most ${MAX_REDIRECT_URIS} redirect_uris are allowed.`);
  }
  const unique = new Set<string>();
  for (const value of values) {
    const raw = String(value);
    if (raw.length > MAX_REDIRECT_URI_LENGTH) {
      throw new InvalidClientMetadataError('redirect_uri is too long.');
    }
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new InvalidClientMetadataError('redirect_uri must be an absolute URI.');
    }
    if (url.username || url.password) {
      throw new InvalidClientMetadataError('redirect_uri must not contain credentials.');
    }
    if (url.hash) {
      throw new InvalidClientMetadataError('redirect_uri must not contain a fragment.');
    }
    const scheme = url.protocol.slice(0, -1).toLowerCase();
    if (scheme === 'http') {
      if (!isLoopbackHost(url.hostname)) {
        throw new InvalidClientMetadataError('Plain HTTP redirect_uri is only allowed on loopback.');
      }
    } else if (scheme !== 'https') {
      throw new InvalidClientMetadataError('redirect_uri must use https, or http on a loopback host.');
    }
    unique.add(raw);
  }
  return [...unique];
}

function normalizeGrantTypes(values: string[] | undefined): string[] {
  if (!values || values.length === 0) return ['authorization_code', 'refresh_token'];
  if (values.some((value) => !SUPPORTED_GRANT_TYPES.has(value))) {
    throw new InvalidClientMetadataError('Unsupported grant_type; use authorization_code or refresh_token.');
  }
  return [...new Set(values)];
}

function normalizeResponseTypes(values: string[] | undefined): string[] {
  if (!values || values.length === 0) return ['code'];
  if (values.some((value) => !SUPPORTED_RESPONSE_TYPES.has(value))) {
    throw new InvalidClientMetadataError('Unsupported response_type; use code.');
  }
  return [...new Set(values)];
}

function clientMetadata(
  input: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>,
  grantTypes: string[],
  responseTypes: string[],
  clientName: string | null,
): Record<string, unknown> {
  const metadata: Record<string, unknown> = {
    grant_types: grantTypes,
    response_types: responseTypes,
    token_endpoint_auth_method: 'none',
  };
  if (clientName) metadata.client_name = clientName;
  for (const key of [
    'client_uri',
    'logo_uri',
    'scope',
    'contacts',
    'tos_uri',
    'policy_uri',
    'software_id',
    'software_version',
  ] as const) {
    const value = input[key];
    if (value === undefined) continue;
    if (value instanceof URL) metadata[key] = value.href;
    else if (Array.isArray(value)) metadata[key] = value.map(String);
    else metadata[key] = String(value);
  }
  return metadata;
}

function normalizeScopes(scopes: string[] | undefined): string[] {
  if (!scopes) return [DEFAULT_SCOPE];
  const clean = [...new Set(
    scopes
      .flatMap((scope) => scope.split(' '))
      .map((scope) => scope.trim())
      .filter(Boolean),
  )];
  if (clean.length === 0) return [DEFAULT_SCOPE];
  if (clean.length > MAX_SCOPES) throw new InvalidScopeError('Too many scopes requested.');
  if (clean.some((scope) => scope.length > MAX_SCOPE_LENGTH)) {
    throw new InvalidScopeError('A requested scope is too long.');
  }
  if (clean.some((scope) => !SUPPORTED_SCOPES.has(scope))) {
    throw new InvalidScopeError('Unsupported scope requested.');
  }
  return clean;
}

/** Validate scopes before rendering a login or consent page. */
export function assertSupportedScopes(scopes: string[] | undefined): void {
  normalizeScopes(scopes);
}

function narrowScopes(requested: string[], granted: string[]): string[] {
  const clean = normalizeScopes(requested);
  if (clean.some((scope) => !granted.includes(scope))) {
    throw new InvalidScopeError('Requested scope exceeds the original grant.');
  }
  return clean;
}

function redirectHost(value: string): string {
  try {
    const url = new URL(value);
    return url.host || url.protocol;
  } catch {
    return '[invalid]';
  }
}

