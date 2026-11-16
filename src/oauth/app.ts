import express, { type Request, type Response } from 'express';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createOAuthMetadata, mcpAuthMetadataRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { authorizationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/authorize.js';
import { clientRegistrationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/register.js';
import { revocationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/revoke.js';
import { tokenHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/token.js';
import { metadataHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/metadata.js';
import type { OAuthProtectedResourceMetadata } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { AppConfig, BrowserLogin, Logger } from '../core/api.js';
import { toPublicError } from '../core/api.js';
import { errorPage } from '../portal/api.js';
import type { SlidingWindowRateLimiter } from '../portal/api.js';
import { oauthLoginPage } from './pages.js';
import type { NovaOAuthProvider } from './provider.js';
import { oauthPaths } from './paths.js';
import { OAUTH_SCOPES, type OAuthService } from './service.js';

const MAX_LOGIN_BODY = '16kb';
const MAX_AUTHORIZE_URL_LENGTH = 4096;

export interface OAuthAppOptions {
  config: AppConfig;
  service: BrowserLogin;
  oauth: OAuthService;
  provider: NovaOAuthProvider;
  logger: Logger;
  loginLimiter: SlidingWindowRateLimiter;
  clientIp(req: IncomingMessage): string;
  assertSameOrigin(req: IncomingMessage, res: ServerResponse): boolean;
  setSessionCookie(res: ServerResponse, userId: string): void;
}

/**
 * Express sub-application for OAuth discovery, DCR, authorization and token
 * endpoints. It is invoked from the raw Node listener only for its own paths,
 * so `/mcp` keeps the exact byte-level handling used by Streamable HTTP.
 */
export function createOAuthApp(options: OAuthAppOptions): express.Express {
  const { config, provider, oauth, logger } = options;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.portal.trustProxy);
  app.use((_req, res, next) => {
    // The login and consent pages are self-contained documents: inline CSS,
    // no scripts, no third-party assets.
    res.setHeader(
      'content-security-policy',
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    );
    next();
  });

  const baseUrl = new URL(config.portal.publicBaseUrl);
  // Canonical issuer without a trailing slash. Some MCP hosts append
  // well-known paths to this value directly, so a trailing slash produces
  // `//.well-known/...` and breaks discovery.
  const issuer = baseUrl.origin;
  const resourceServerUrl = new URL(config.http.path, baseUrl);
  if (resourceServerUrl.href !== oauth.resourceServerUrl) {
    throw new Error('OAuth resource URL does not match the token audience configuration.');
  }
  const scopesSupported = [...OAUTH_SCOPES];
  const metadata = createOAuthMetadata({
    provider,
    issuerUrl: new URL(issuer),
    baseUrl,
    scopesSupported,
    serviceDocumentationUrl: baseUrl,
  });
  // This server only accepts public clients with PKCE. Advertising a secret
  // method would make some hosts try to use a client_secret we never issue.
  metadata.issuer = issuer;
  metadata.token_endpoint_auth_methods_supported = ['none'];
  metadata.revocation_endpoint_auth_methods_supported = ['none'];

  // Consent is a state-changing browser action. The SDK handler accepts POST
  // without checking Origin, so reject cross-site form submissions before it
  // can issue a code.
  app.use(oauthPaths.authorize, (req, res, next) => {
    if (req.method === 'POST' && !options.assertSameOrigin(req, res)) return;
    next();
  });
  app.use(oauthPaths.authorize, authorizationHandler({ provider }));
  app.use(oauthPaths.token, tokenHandler({ provider }));
  app.use(oauthPaths.register, clientRegistrationHandler({ clientsStore: provider.clientsStore }));
  app.use(oauthPaths.revoke, revocationHandler({ provider }));
  app.use(
    mcpAuthMetadataRouter({
      oauthMetadata: metadata,
      resourceServerUrl,
      scopesSupported,
      resourceName: 'Nova MCP',
      serviceDocumentationUrl: baseUrl,
    }),
  );

  // RFC 9728 permits the resource metadata at the origin root as well. Some
  // hosts probe the root before the path-specific URL; serve both.
  const protectedResourceMetadata: OAuthProtectedResourceMetadata = {
    resource: resourceServerUrl.href,
    authorization_servers: [issuer],
    scopes_supported: scopesSupported,
    resource_name: 'Nova MCP',
    resource_documentation: baseUrl.href,
  };
  app.use(oauthPaths.protectedResourceMetadata, metadataHandler(protectedResourceMetadata));

  app.post(
    oauthPaths.login,
    express.urlencoded({ extended: false, limit: MAX_LOGIN_BODY }),
    async (req: Request, res: Response) => {
      res.setHeader('cache-control', 'no-store');
      if (!options.assertSameOrigin(req, res)) return;

      const authorizeUrl = safeAuthorizeUrl(req.body?.authorize_url);
      if (!authorizeUrl) {
        res.status(400).type('html').send(errorPage(400, '授权请求无效，请回到 MCP 客户端重新发起连接。'));
        return;
      }
      const clientId = new URL(authorizeUrl, 'http://localhost').searchParams.get('client_id') ?? '';
      const client = await oauth.clientsStore.getClient(clientId);
      if (!client) {
        res.status(400).type('html').send(errorPage(400, 'OAuth 客户端不存在，请回到 MCP 客户端重新发起连接。'));
        return;
      }

      const ip = options.clientIp(req);
      const limit = options.loginLimiter.consume(ip);
      if (!limit.allowed) {
        res.setHeader('retry-after', String(limit.retryAfterSeconds));
        res.status(429).type('html').send(
          oauthLoginPage({
            authorizeUrl,
            clientName: client.client_name ?? null,
            clientId: client.client_id,
            error: `登录尝试过于频繁，请 ${limit.retryAfterSeconds} 秒后再试。`,
          }),
        );
        return;
      }

      const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!username || username.length > 128 || !password || password.length > 256) {
        res.status(400).type('html').send(
          oauthLoginPage({
            authorizeUrl,
            clientName: client.client_name ?? null,
            clientId: client.client_id,
            username,
            error: '请输入有效的学号和密码。',
          }),
        );
        return;
      }

      try {
        const outcome = await options.service.login(
          username,
          password,
          {
            ipHash: options.service.ipHash(ip),
            userAgent: req.headers['user-agent'],
          },
        );
        options.setSessionCookie(res, outcome.user.id);
        logger.info('OAuth browser login succeeded', {
          clientId: client.client_id,
          userId: outcome.user.id,
        });
        res.redirect(302, authorizeUrl);
      } catch (error) {
        const publicError = toPublicError(error);
        logger.warn('OAuth browser login failed', {
          code: publicError.code,
          clientId: client.client_id,
          ipHash: options.service.ipHash(ip),
        });
        const message = loginErrorMessage(publicError);
        res.status(loginStatus(publicError.code)).type('html').send(
          oauthLoginPage({
            authorizeUrl,
            clientName: client.client_name ?? null,
            clientId: client.client_id,
            username,
            error: message,
          }),
        );
      }
    },
  );

  app.use((error: unknown, _req: Request, res: Response, next: express.NextFunction) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    logger.error('OAuth endpoint failed', { error });
    res.status(500).type('html').send(errorPage(500, 'OAuth 服务暂时不可用，请稍后重试。'));
  });

  return app;
}

function safeAuthorizeUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_AUTHORIZE_URL_LENGTH) {
    return null;
  }
  if (!value.startsWith(`${oauthPaths.authorize}?`)) return null;
  try {
    const parsed = new URL(value, 'http://localhost');
    if (parsed.origin !== 'http://localhost' || parsed.pathname !== oauthPaths.authorize) return null;
    if (!parsed.searchParams.get('client_id')) return null;
    if (!parsed.searchParams.get('redirect_uri')) return null;
    if (!parsed.searchParams.get('code_challenge')) return null;
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}

function loginErrorMessage(error: ReturnType<typeof toPublicError>): string {
  switch (error.code) {
    case 'CAS_LOGIN_REJECTED':
    case 'CAS_SERVICE_REJECTED':
      return error.message;
    case 'CAS_CAPTCHA_FAILED':
      return '南京大学滑动验证未通过，请重试。';
    case 'CAS_UNREACHABLE':
      return '暂时无法连接南京大学 CAS，请稍后重试。';
    case 'INVALID_INPUT':
      return error.message;
    default:
      return '登录失败，请稍后重试。';
  }
}

function loginStatus(code: string): number {
  if (code === 'AUTH_REQUIRED') return 409;
  if (code === 'CAS_LOGIN_REJECTED') return 401;
  if (code === 'CAS_UNREACHABLE') return 502;
  return 400;
}
