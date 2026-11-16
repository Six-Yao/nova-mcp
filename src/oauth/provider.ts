import type { IncomingMessage } from 'node:http';
import type { Response } from 'express';
import type { OAuthServerProvider } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { AuthorizationParams } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { Logger, SignedCookieCodec } from '../core/api.js';
import { PORTAL_COOKIE } from '../core/api.js';
import { oauthConsentPage, oauthLoginPage } from './pages.js';
import { oauthPaths } from './paths.js';
import { assertSupportedScopes, type OAuthService, type OAuthUser } from './service.js';


export interface NovaOAuthProviderOptions {
  oauth: OAuthService;
  cookie: SignedCookieCodec;
  hasActiveSession(userId: string): Promise<boolean>;
  logger: Logger;
}

interface AuthorizationFields {
  client_id: string;
  redirect_uri: string;
  response_type: string;
  code_challenge: string;
  code_challenge_method: string;
  scope?: string;
  state?: string;
  resource?: string;
}

/**
 * OAuth provider adapter for the MCP SDK router.
 *
 * The browser identity comes from the same signed portal cookie as the
 * dashboard. No OAuth credential is issued until the user has both a live NJU
 * session and has explicitly approved the client on the consent screen.
 */
export class NovaOAuthProvider implements OAuthServerProvider {
  readonly clientsStore;
  private readonly oauth: OAuthService;
  private readonly cookie: SignedCookieCodec;
  private readonly hasActiveSession: (userId: string) => Promise<boolean>;
  private readonly logger: Logger;

  constructor(options: NovaOAuthProviderOptions) {
    this.oauth = options.oauth;
    this.clientsStore = options.oauth.clientsStore;
    this.cookie = options.cookie;
    this.hasActiveSession = options.hasActiveSession;
    this.logger = options.logger;
  }

  async authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response,
  ): Promise<void> {
    res.setHeader('cache-control', 'no-store');
    // Reject unsupported scopes before the browser sees a login or consent
    // page. Nova only has one scope today; do not grant a scope it cannot
    // enforce just because a DCR client asked for it.
    assertSupportedScopes(params.scopes);
    const fields = authorizationFields(client, params);
    const user = await this.resolveUser(res.req);

    if (!user) {
      this.renderLogin(res, fields, client);
      return;
    }

    const body = requestBody(res.req);
    const decision = scalar(body.decision) ?? scalar(body.approve);
    if (decision === 'deny' || decision === '0' || decision === 'false') {
      this.redirectError(res, params, 'access_denied', 'The user denied the authorization request.');
      return;
    }
    if (decision === 'allow' || decision === '1' || decision === 'true') {
      const code = await this.oauth.createAuthorizationCode({
        clientId: client.client_id,
        userId: user.id,
        redirectUri: params.redirectUri,
        codeChallenge: params.codeChallenge,
        scopes: params.scopes ?? [],
        resource: params.resource?.href ?? null,
      });
      const target = new URL(params.redirectUri);
      target.searchParams.set('code', code);
      if (params.state) target.searchParams.set('state', params.state);
      this.logger.info('OAuth authorization granted', {
        clientId: client.client_id,
        clientName: client.client_name ?? null,
        userId: user.id,
      });
      res.redirect(302, target.href);
      return;
    }

    this.renderConsent(res, fields, client, params.scopes ?? []);
  }

  async challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
  ): Promise<string> {
    return this.oauth.challengeForAuthorizationCode(client, authorizationCode);
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    return this.oauth.exchangeAuthorizationCode(
      client,
      authorizationCode,
      codeVerifier,
      redirectUri,
      resource,
    );
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL,
  ): Promise<OAuthTokens> {
    return this.oauth.exchangeRefreshToken(client, refreshToken, scopes, resource);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    return this.oauth.verifyAccessToken(token);
  }

  async revokeToken(
    client: OAuthClientInformationFull,
    request: OAuthTokenRevocationRequest,
  ): Promise<void> {
    return this.oauth.revokeToken(client, request);
  }

  private async resolveUser(req: IncomingMessage): Promise<OAuthUser | null> {
    const userId = this.cookie.read(readCookie(req, PORTAL_COOKIE));
    if (!userId) return null;
    if (!(await this.hasActiveSession(userId))) return null;
    const user = await this.oauth.getUser(userId);
    return user && user.status === 'active' ? user : null;
  }

  private renderLogin(
    res: Response,
    fields: AuthorizationFields,
    client: OAuthClientInformationFull,
  ): void {
    res.status(200).type('html').send(
      oauthLoginPage({
        authorizeUrl: authorizeUrl(fields),
        clientName: client.client_name ?? null,
        clientId: client.client_id,
        notice: '请先登录南京大学统一身份认证，再确认授权。',
      }),
    );
  }

  private renderConsent(
    res: Response,
    fields: AuthorizationFields,
    client: OAuthClientInformationFull,
    scopes: string[],
  ): void {
    res.status(200).type('html').send(
      oauthConsentPage({
        clientName: client.client_name || client.client_id,
        clientId: client.client_id,
        redirectUri: fields.redirect_uri,
        scopes: scopes.length > 0 ? scopes : ['mcp'],
        fields: { ...fields },
      }),
    );
  }

  private redirectError(
    res: Response,
    params: AuthorizationParams,
    code: string,
    description: string,
  ): void {
    const target = new URL(params.redirectUri);
    target.searchParams.set('error', code);
    target.searchParams.set('error_description', description);
    if (params.state) target.searchParams.set('state', params.state);
    res.redirect(302, target.href);
  }
}

function authorizationFields(
  client: OAuthClientInformationFull,
  params: AuthorizationParams,
): AuthorizationFields {
  return {
    client_id: client.client_id,
    redirect_uri: params.redirectUri,
    response_type: 'code',
    code_challenge: params.codeChallenge,
    code_challenge_method: 'S256',
    ...(params.scopes && params.scopes.length > 0 ? { scope: params.scopes.join(' ') } : {}),
    ...(params.state ? { state: params.state } : {}),
    ...(params.resource ? { resource: params.resource.href } : {}),
  };
}

function authorizeUrl(fields: AuthorizationFields): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) params.set(key, value);
  }
  return `${oauthPaths.authorize}?${params.toString()}`;
}

function requestBody(req: IncomingMessage & { body?: unknown }): Record<string, unknown> {
  return typeof req.body === 'object' && req.body !== null ? (req.body as Record<string, unknown>) : {};
}

function scalar(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return undefined;
}

function readCookie(req: IncomingMessage, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

