import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AppConfig, Logger } from '../core/api.js';
import {
  PORTAL_COOKIE,
  SignedCookieCodec,
  clientIp,
  headerValue,
  sendHtml,
  sendJson,
  setBaseHeaders,
  setCookie,
} from '../core/api.js';
import type { SessionService } from '../auth/api.js';
import { createOAuthApp, isOAuthPath, NovaOAuthProvider, type OAuthService } from '../oauth/api.js';
import { handleManagedMcpProxy, handleMcp } from '../mcp/api.js';
import { errorPage, handlePortal, SlidingWindowRateLimiter } from '../portal/api.js';

const SESSION_CREATE_LIMIT = 60;
const SESSION_CREATE_WINDOW_SECONDS = 60;

export interface HttpServerOptions {
  config: AppConfig;
  service: SessionService;
  logger: Logger;
  oauth?: OAuthService;
}

export interface HttpServerHandle {
  /** Public MCP endpoint derived from NOVA_PUBLIC_BASE_URL. */
  url: string;
  /** Actual bound HTTP origin, useful for tests and local diagnostics. */
  listenUrl: string;
  portalUrl: string;
  close(): Promise<void>;
}

interface RequestContext {
  config: AppConfig;
  service: SessionService;
  logger: Logger;
  oauth: OAuthService | null;
  oauthApp: ReturnType<typeof createOAuthApp> | null;
  mcpUrl: string;
  portalUrl: string;
  loginLimiter: SlidingWindowRateLimiter;
  sessionCreateLimiter: SlidingWindowRateLimiter;
  sessionCookie: SignedCookieCodec;
}

export async function startHttpServer(options: HttpServerOptions): Promise<HttpServerHandle> {
  const { config, service, logger } = options;
  const mcpUrl = new URL(config.http.path, config.portal.publicBaseUrl).toString();
  const portalUrl = config.portal.publicBaseUrl;

  const context: RequestContext = {
    config,
    service,
    logger,
    oauth: options.oauth ?? null,
    oauthApp: null,
    mcpUrl,
    portalUrl,
    loginLimiter: new SlidingWindowRateLimiter(
      config.portal.loginRateLimit,
      config.portal.loginRateWindowSeconds,
    ),
    sessionCreateLimiter: new SlidingWindowRateLimiter(
      SESSION_CREATE_LIMIT,
      SESSION_CREATE_WINDOW_SECONDS,
    ),
    sessionCookie: new SignedCookieCodec(
      config.masterKey,
      'session',
      config.portal.sessionTtlSeconds,
    ),
  };

  if (context.oauth) {
    const provider = new NovaOAuthProvider({
      oauth: context.oauth,
      cookie: context.sessionCookie,
      hasActiveSession: (userId) => service.hasActiveSession(userId),
      logger,
    });
    context.oauthApp = createOAuthApp({
      config,
      service,
      oauth: context.oauth,
      provider,
      logger,
      loginLimiter: context.loginLimiter,
      clientIp: (req) => clientIp(req, config),
      assertSameOrigin: (req, res) => assertSameOrigin(req, res, context),
      setSessionCookie: (res, userId) =>
        setCookie(
          res,
          PORTAL_COOKIE,
          context.sessionCookie.issue(userId),
          config.portal.sessionTtlSeconds,
          config.portal.secureCookies,
        ),
    });
  }

  const httpServer = createServer((req, res) => {
    void handleRequest(req, res, context).catch((error: unknown) => {
      logger.error('http request failed', {
        method: req.method,
        path: safeRequestPath(req.url),
        error,
      });
      if (!res.headersSent) {
        sendJson(res, 500, { error: { code: 'INTERNAL_ERROR', message: 'Internal error.' } });
      } else {
        res.destroy();
      }
    });
  });

  httpServer.on('clientError', (error, socket) => {
    logger.warn('http client error', { error });
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(config.http.port, config.http.host, () => {
      httpServer.off('error', reject);
      resolve();
    });
  });

  httpServer.on('error', (error) => logger.error('http server error', { error }));

  const address = httpServer.address();
  const port = typeof address === 'object' && address ? address.port : config.http.port;
  const displayHost =
    config.http.host === '0.0.0.0' || config.http.host === '::' ? '127.0.0.1' : config.http.host;
  const urlHost = displayHost.includes(':') ? `[${displayHost}]` : displayHost;
  const listenUrl = `http://${urlHost}:${port}`;

  logger.info('http server listening', {
    listen: `${config.http.host}:${port}`,
    mcp: mcpUrl,
    portal: portalUrl,
  });

  return {
    url: mcpUrl,
    listenUrl,
    portalUrl,
    async close(): Promise<void> {
      const closed = new Promise<void>((resolve, reject) => {
        httpServer.close((error) => (error ? reject(error) : resolve()));
      });
      httpServer.closeAllConnections();
      await closed;
      logger.info('http server stopped');
    },
  };
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  context: RequestContext,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  setBaseHeaders(res);

  if (url.pathname === '/healthz' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, service: 'nova-mcp', version: context.config.version });
    return;
  }

  if (url.pathname === '/.well-known/nova-jwks.json' && req.method === 'GET') {
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'public, max-age=300',
    });
    res.end(JSON.stringify(context.service.jwks));
    return;
  }

  if (context.oauthApp && isOAuthPath(url.pathname)) {
    context.oauthApp(req, res);
    return;
  }

  if (url.pathname === context.config.http.path) {
    await handleMcp(req, res, url, {
      config: context.config,
      service: context.service,
      logger: context.logger,
      oauth: context.oauth,
      sessionCreateLimiter: context.sessionCreateLimiter,
    });
    return;
  }

  const managedPrefix = `${context.config.http.path}/`;
  if (url.pathname.startsWith(managedPrefix)) {
    const rawSlug = url.pathname.slice(managedPrefix.length);
    let slug: string;
    try {
      slug = decodeURIComponent(rawSlug);
    } catch {
      sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'Managed MCP not found.' } });
      return;
    }
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) {
      sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'Managed MCP not found.' } });
      return;
    }
    await handleManagedMcpProxy(req, res, slug, {
      config: context.config,
      service: context.service,
      logger: context.logger,
      oauth: context.oauth,
    });
    return;
  }

  await handlePortal(req, res, url, {
    config: context.config,
    service: context.service,
    logger: context.logger,
    mcpUrl: context.mcpUrl,
    portalUrl: context.portalUrl,
    loginLimiter: context.loginLimiter,
    sessionCookie: context.sessionCookie,
  });
}

function assertSameOrigin(
  req: IncomingMessage,
  res: ServerResponse,
  context: RequestContext,
): boolean {
  const origin = headerValue(req.headers.origin);
  if (origin) {
    try {
      if (new URL(origin).origin !== new URL(context.config.portal.publicBaseUrl).origin) {
        sendHtml(res, 403, errorPage(403, '跨站请求已被拒绝。'));
        return false;
      }
    } catch {
      sendHtml(res, 403, errorPage(403, '请求来源无效。'));
      return false;
    }
  }
  const site = headerValue(req.headers['sec-fetch-site']);
  if (site === 'cross-site') {
    sendHtml(res, 403, errorPage(403, '跨站请求已被拒绝。'));
    return false;
  }
  return true;
}

function safeRequestPath(raw: string | undefined): string {
  if (!raw) return '/';
  const path = raw.split('?')[0] ?? '/';
  return path.length > 200 ? `${path.slice(0, 200)}…` : path;
}
