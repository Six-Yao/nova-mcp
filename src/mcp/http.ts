import type { IncomingMessage, ServerResponse } from 'node:http';
import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type {
  AgentSessionRef,
  AppConfig,
  AuthContext,
  Logger,
  UserSummary,
} from '../core/api.js';
import {
  BodyTooLargeError,
  TokenManager,
  UnsupportedMediaTypeError,
  clientIp,
  headerValue,
  readJsonBody,
  sendJson,
  toPublicError,
} from '../core/api.js';
import type { SessionService } from '../auth/api.js';
import type { OAuthService } from '../oauth/api.js';
import type { ToolContext } from './context.js';
import { createMcpServer } from './server.js';

/** Cap anonymous session creation per source IP; tool traffic is not limited. */
export const SESSION_CREATE_LIMIT = 60;
export const SESSION_CREATE_WINDOW_SECONDS = 60;

interface RateLimiter {
  consume(key: string): { allowed: boolean; retryAfterSeconds: number };
}

/** Everything the MCP handler needs. The server module owns their lifecycle. */
export interface McpRequestContext {
  config: AppConfig;
  service: SessionService;
  logger: Logger;
  oauth: OAuthService | null;
  sessionCreateLimiter: RateLimiter;
}

export async function handleMcp(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  context: McpRequestContext,
): Promise<void> {
  // OAuth is the default. `/mcp?session=1` is the explicit browser-session
  // mode for hosts that cannot perform OAuth and need the `nju_login` flow.
  // Keeping the modes distinct avoids guessing a host's capabilities from a
  // User-Agent or client name.
  const sessionMode = url.searchParams.get('session') === '1';
  const origin = headerValue(req.headers.origin);
  if (origin) {
    if (!isAllowedOrigin(origin, context)) {
      sendJson(res, 403, { error: { code: 'ORIGIN_NOT_ALLOWED', message: 'Origin is not allowed.' } });
      return;
    }
    applyCorsHeaders(res, origin);
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'cache-control': 'no-store' });
    res.end();
    return;
  }
  if (!['POST', 'GET', 'DELETE'].includes(req.method ?? '')) {
    res.setHeader('allow', 'POST, GET, DELETE, OPTIONS');
    sendJson(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' } });
    return;
  }

  let body: unknown;
  if (req.method === 'POST') {
    try {
      body = await readJsonBody(req);
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        sendJson(res, 413, { error: { code: 'BODY_TOO_LARGE', message: 'Request body is too large.' } });
      } else if (error instanceof UnsupportedMediaTypeError) {
        sendJson(res, 415, {
          error: {
            code: 'UNSUPPORTED_MEDIA_TYPE',
            message: 'Content-Type must be application/json.',
          },
        });
      } else {
        sendJson(res, 400, {
          jsonrpc: '2.0',
          error: { code: -32700, message: 'Parse error' },
          id: null,
        });
      }
      return;
    }
  }

  const isInitialize = req.method === 'POST' && isInitializeRequest(body);
  let session: AgentSessionRef | null = null;
  let sessionUser: UserSummary | null = null;
  const presentedSession = headerValue(req.headers['mcp-session-id']);

  if (presentedSession) {
    if (!TokenManager.isAgentSession(presentedSession)) {
      // A stale or malformed session header may be replaced during initialize;
      // every other request gets the standard 404 so the client reinitializes.
      if (!isInitialize) return sendSessionNotFound(res);
    } else {
      const found = await context.service.resolveAgentSession(presentedSession);
      if (found) {
        session = found.session;
        sessionUser = found.user;
      } else if (!isInitialize) {
        return sendSessionNotFound(res);
      }
    }
  }

  const bearer = TokenManager.normalizeBearer(req.headers.authorization);
  const oauthBearer = Boolean(
    bearer && context.oauth && TokenManager.isOAuthAccessToken(bearer),
  );
  let bearerAuth: AuthContext | null = null;

  if (bearer) {
    if (!oauthBearer) {
      // Static bearer tokens were removed. Only a live OAuth access token is a
      // valid Authorization credential; do not silently treat it as anonymous.
      res.setHeader('www-authenticate', authChallenge(context, true));
      sendJson(res, 401, {
        error: {
          code: 'AUTH_REQUIRED',
          message: 'Only OAuth access tokens are accepted. Use /mcp?session=1 for the nju_login flow.',
        },
      });
      return;
    }
    try {
      bearerAuth = await context.oauth!.authenticate(bearer);
    } catch (error) {
      const publicError = toPublicError(error);
      res.setHeader('www-authenticate', authChallenge(context, true));
      sendJson(res, publicError.code === 'AUTH_REQUIRED' ? 401 : 500, {
        error: { code: publicError.code, message: publicError.message },
      });
      return;
    }
  }

  if (bearerAuth) {
    // OAuth is stateless and its identity is the token, not Mcp-Session-Id.
    // Drop any Agent session supplied alongside the bearer so one user cannot
    // attach another user's session to an OAuth request.
    session = null;
    sessionUser = null;
    bearerAuth = { ...bearerAuth, agentSession: null };
  }

  if (isInitialize && !session && !bearerAuth) {
    if (!sessionMode) {
      res.setHeader('www-authenticate', authChallenge(context, false));
      sendJson(res, 401, {
        error: {
          code: 'AUTH_REQUIRED',
          message:
            'OAuth is required for this endpoint. Hosts without OAuth support can use /mcp?session=1 and the nju_login tool.',
        },
      });
      return;
    }
    // Session-mode hosts get a fresh anonymous session here. The browser login
    // binds it to an NJU account; the session itself carries no credential.
    const ip = clientIp(req, context.config);
    const limited = context.sessionCreateLimiter.consume(ip);
    if (!limited.allowed) {
      res.setHeader('retry-after', String(limited.retryAfterSeconds));
      sendJson(res, 429, {
        error: { code: 'RATE_LIMITED', message: 'Too many new MCP sessions. Try again shortly.' },
      });
      return;
    }
    const clientInfo = initializeClientInfo(body);
    const opened = await context.service.openAgentSession({
      ...clientInfo,
      userAgent: headerValue(req.headers['user-agent']),
      ipHash: context.service.ipHash(ip),
    });
    session = opened.session;
    res.setHeader('mcp-session-id', opened.raw);
  }

  if (req.method === 'DELETE') {
    if (session) await context.service.closeAgentSession(session);
    res.writeHead(204, { 'cache-control': 'no-store' });
    res.end();
    return;
  }

  if (!isInitialize && !session && !bearerAuth) {
    res.setHeader('www-authenticate', authChallenge(context, false));
    sendJson(res, 401, {
      error: {
        code: 'AUTH_REQUIRED',
        message: 'Complete OAuth, or call initialize in /mcp?session=1 to start the nju_login flow.',
      },
    });
    return;
  }

  const authContext: AuthContext | null = bearerAuth
    ? { ...bearerAuth, agentSession: session }
    : sessionUser
      ? { user: sessionUser, agentSession: session, method: 'agent-session' }
      : null;
  const toolContext: ToolContext = {
    auth: authContext,
    agentSession: session,
  };

  const server = createMcpServer(
    { config: context.config, service: context.service, logger: context.logger },
    toolContext,
  );
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  let released = false;
  const release = async (): Promise<void> => {
    if (released) return;
    released = true;
    await transport.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  };
  res.on('close', () => {
    void release();
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (error) {
    context.logger.error('mcp http request failed', { error });
    await release();
    if (!res.headersSent) {
      sendJson(res, 500, { error: { code: 'INTERNAL_ERROR', message: 'Internal error.' } });
    } else {
      res.destroy();
    }
  }
}

function authChallenge(context: McpRequestContext, invalidToken: boolean): string {
  const resource = getOAuthProtectedResourceMetadataUrl(
    new URL(context.config.http.path, context.config.portal.publicBaseUrl),
  );
  return (
    `Bearer realm="nova-mcp", resource_metadata="${resource}"` +
    (invalidToken ? ', error="invalid_token"' : '')
  );
}

function isInitializeRequest(body: unknown): boolean {
  return (
    typeof body === 'object' &&
    body !== null &&
    (body as { method?: unknown }).method === 'initialize'
  );
}

function initializeClientInfo(body: unknown): { clientName?: string; clientVersion?: string } {
  if (typeof body !== 'object' || body === null) return {};
  const params = (body as { params?: unknown }).params;
  if (typeof params !== 'object' || params === null) return {};
  const client = (params as { clientInfo?: unknown }).clientInfo;
  if (typeof client !== 'object' || client === null) return {};
  const info = client as { name?: unknown; version?: unknown };
  return {
    ...(typeof info.name === 'string' ? { clientName: info.name } : {}),
    ...(typeof info.version === 'string' ? { clientVersion: info.version } : {}),
  };
}

function sendSessionNotFound(res: ServerResponse): void {
  res.setHeader('cache-control', 'no-store');
  sendJson(res, 404, {
    jsonrpc: '2.0',
    error: { code: -32001, message: 'MCP session not found or expired.' },
    id: null,
  });
}

function isAllowedOrigin(origin: string, context: McpRequestContext): boolean {
  try {
    return new URL(origin).origin === new URL(context.config.portal.publicBaseUrl).origin;
  } catch {
    return false;
  }
}

function applyCorsHeaders(res: ServerResponse, origin: string): void {
  res.setHeader('access-control-allow-origin', origin);
  res.setHeader('vary', 'Origin');
  res.setHeader('access-control-allow-methods', 'POST, GET, DELETE, OPTIONS');
  res.setHeader(
    'access-control-allow-headers',
    'authorization, content-type, mcp-protocol-version, mcp-session-id',
  );
  res.setHeader('access-control-expose-headers', 'mcp-session-id, mcp-protocol-version');
  res.setHeader('access-control-max-age', '600');
}
