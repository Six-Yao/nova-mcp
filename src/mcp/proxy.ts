import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import type { AppConfig, AuthContext, Logger, UserSummary } from '../core/api.js';
import {
  BodyTooLargeError,
  TokenManager,
  UnsupportedMediaTypeError,
  headerValue,
  isNovaError,
  readBody,
  sendJson,
  toPublicError,
} from '../core/api.js';
import type { SessionService } from '../auth/api.js';
import type { ManagedMcpTarget } from '../auth/api.js';
import type { OAuthService } from '../oauth/api.js';

const PROXY_BODY_LIMIT = 1024 * 1024;
const CONNECT_TIMEOUT_MS = 15_000;

export interface ManagedProxyContext {
  config: AppConfig;
  service: SessionService;
  logger: Logger;
  oauth: OAuthService | null;
}

/**
 * Proxy one `/mcp/<slug>` request to a registered managed MCP.
 *
 * The caller's Nova credential never leaves the gateway. The upstream sees a
 * short-lived Ed25519 assertion for this user, Agent/OAuth principal and MCP.
 * Upstream `Mcp-Session-Id` values are sealed in PostgreSQL; the browser or
 * Agent only ever sees a gateway session identifier.
 */
export async function handleManagedMcpProxy(
  req: IncomingMessage,
  res: ServerResponse,
  slug: string,
  context: ManagedProxyContext,
): Promise<void> {
  const origin = headerValue(req.headers.origin);
  if (origin && !isAllowedOrigin(origin, context.config)) {
    sendJson(res, 403, { error: { code: 'ORIGIN_NOT_ALLOWED', message: 'Origin is not allowed.' } });
    return;
  }
  if (origin) applyCorsHeaders(res, origin);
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

  const target = await context.service.findManagedMcpTarget(slug);
  if (!target || target.status !== 'published') {
    sendProxyError(res, 404, 'NOT_FOUND', '没有找到这个 MCP。');
    return;
  }

  let body: Buffer | null = null;
  let parsedBody: unknown;
  if (req.method === 'POST') {
    try {
      body = await readProxyBody(req);
      parsedBody = body.length === 0 ? null : (JSON.parse(body.toString('utf8')) as unknown);
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        sendProxyError(res, 413, 'BODY_TOO_LARGE', 'Request body is too large.');
      } else if (error instanceof UnsupportedMediaTypeError) {
        sendProxyError(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.');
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

  const auth = await proxyAuthContext(req, context);
  if (!auth) {
    res.setHeader('www-authenticate', proxyChallenge(context));
    sendProxyError(
      res,
      401,
      'AUTH_REQUIRED',
      'This managed MCP requires an OAuth access token or an authenticated Nova Agent session.',
    );
    return;
  }

  let access;
  try {
    access = await context.service.authorizeManagedMcp(auth, target.slug);
  } catch (error) {
    sendProxyServiceError(res, error, context);
    return;
  }

  const isInitialize = req.method === 'POST' && isInitializeRequest(parsedBody);
  const presented = headerValue(req.headers['mcp-session-id']);
  let mapping = null;
  if (presented && auth && !isInitialize) {
    mapping = await context.service.findManagedProxySession(auth, target, presented);
    if (!mapping) {
      sendSessionNotFound(res);
      return;
    }
  }

  let assertion;
  try {
    assertion = await context.service.assertionForManagedMcp(auth, access, 300);
  } catch (error) {
    sendProxyServiceError(res, error, context);
    return;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONNECT_TIMEOUT_MS);
  // Stop the upstream connection if the caller goes away before headers arrive.
  res.once('close', () => controller.abort());
  let upstream: Response;
  try {
    upstream = await fetch(target.upstreamUrl, {
      method: req.method,
      headers: upstreamHeaders(req, target, assertion.assertion, mapping?.upstreamSessionId ?? null),
      ...(body && body.length > 0 ? { body } : {}),
      signal: controller.signal,
      redirect: 'error',
    });
  } catch (error) {
    clearTimeout(timer);
    context.logger.warn('managed mcp upstream request failed', {
      slug: target.slug,
      error,
    });
    if (!res.headersSent) {
      sendProxyError(res, 502, 'UPSTREAM_UNAVAILABLE', '上游 MCP 暂时不可用。');
    }
    return;
  }
  clearTimeout(timer);

  res.on('close', () => controller.abort());

  const upstreamSessionId = headerValue(upstream.headers.get('mcp-session-id') ?? undefined);
  let gatewaySession = mapping;
  if (upstreamSessionId || mapping) {
    try {
      gatewaySession = await context.service.bindManagedProxySession(
        auth,
        target,
        presented ?? null,
        upstreamSessionId ?? mapping?.upstreamSessionId ?? null,
      );
    } catch (error) {
      // Without a persisted binding the client cannot resume the upstream
      // session, and falling back to the old mapping would return a session id
      // that no longer corresponds to what the upstream just issued. Fail
      // closed and discard the unread upstream body.
      context.logger.warn('could not bind managed mcp session', { slug: target.slug, error });
      await upstream.body?.cancel().catch(() => undefined);
      if (!res.headersSent) {
        sendProxyError(res, 502, 'UPSTREAM_SESSION_FAILED', '无法建立上游 MCP 会话。');
      }
      return;
    }
  }

  const responseHeaders: Record<string, string> = {};
  for (const name of [
    'content-type',
    'cache-control',
    'mcp-protocol-version',
    'retry-after',
    'last-event-id',
  ]) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders[name] = value;
  }
  if (gatewaySession?.raw && upstreamSessionId) {
    responseHeaders['mcp-session-id'] = gatewaySession.raw;
  }
  responseHeaders['cache-control'] ??= 'no-store';

  res.writeHead(upstream.status, responseHeaders);
  if (!upstream.body) {
    res.end();
  } else {
    try {
      await pipeline(
        Readable.fromWeb(upstream.body as unknown as import('node:stream/web').ReadableStream),
        res,
      );
    } catch (error) {
      if (!isPrematureClose(error)) {
        context.logger.warn('managed mcp response stream failed', { slug: target.slug, error });
      }
    }
  }

  if (req.method === 'DELETE' && presented) {
    await context.service
      .closeManagedProxySession(auth, target, presented)
      .catch((error: unknown) =>
        context.logger.warn('could not close managed mcp session', { slug: target.slug, error }),
      );
  }
}

async function proxyAuthContext(
  req: IncomingMessage,
  context: ManagedProxyContext,
): Promise<AuthContext | null> {
  const bearer = TokenManager.normalizeBearer(req.headers.authorization);
  if (bearer) {
    if (!context.oauth || !TokenManager.isOAuthAccessToken(bearer)) return null;
    try {
      const auth = await context.oauth.authenticate(bearer);
      return { ...auth, agentSession: null };
    } catch (error) {
      // Invalid or expired credentials are an ordinary 401. A database or
      // signing failure must not be disguised as "please log in again".
      if (isNovaError(error) && error.code === 'AUTH_REQUIRED') return null;
      throw error;
    }
  }

  const presented = headerValue(req.headers['mcp-session-id']);
  if (!presented || !TokenManager.isAgentSession(presented)) return null;
  const found = await context.service.resolveAgentSession(presented);
  if (!found?.user || !found.session.agent_id) return null;
  return userAuth(found.user, found.session);
}

function userAuth(
  user: UserSummary,
  session: AuthContext['agentSession'],
): AuthContext {
  return { user, agentSession: session, method: 'agent-session' };
}

function upstreamHeaders(
  req: IncomingMessage,
  target: ManagedMcpTarget,
  assertion: string,
  upstreamSessionId: string | null,
): Record<string, string> {
  const headers: Record<string, string> = {
    accept: headerValue(req.headers.accept) ?? 'application/json, text/event-stream',
    authorization: `Bearer ${assertion}`,
    'x-nova-mcp-slug': target.slug,
  };
  const contentType = headerValue(req.headers['content-type']);
  if (contentType) headers['content-type'] = contentType;
  const protocolVersion = headerValue(req.headers['mcp-protocol-version']);
  if (protocolVersion) headers['mcp-protocol-version'] = protocolVersion;
  const lastEventId = headerValue(req.headers['last-event-id']);
  if (lastEventId) headers['last-event-id'] = lastEventId;
  if (upstreamSessionId) headers['mcp-session-id'] = upstreamSessionId;
  return headers;
}

async function readProxyBody(req: IncomingMessage): Promise<Buffer> {
  const contentType = headerValue(req.headers['content-type'])?.toLowerCase() ?? '';
  if (
    contentType &&
    !contentType.startsWith('application/json') &&
    !contentType.includes('+json')
  ) {
    throw new UnsupportedMediaTypeError();
  }
  return readBody(req, PROXY_BODY_LIMIT);
}

function isInitializeRequest(body: unknown): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const message = body as { method?: unknown };
  return message.method === 'initialize';
}

function sendProxyServiceError(
  res: ServerResponse,
  error: unknown,
  context: ManagedProxyContext,
): void {
  const publicError = toPublicError(error);
  if (publicError.code === 'AUTH_REQUIRED' || publicError.code === 'NO_ACTIVE_SESSION') {
    res.setHeader('www-authenticate', proxyChallenge(context));
  }
  const status =
    publicError.code === 'AUTH_REQUIRED' || publicError.code === 'NO_ACTIVE_SESSION'
      ? 401
      : publicError.code === 'ACCESS_DENIED'
        ? 403
        : publicError.code === 'NOT_FOUND'
          ? 404
          : publicError.code === 'INVALID_INPUT'
            ? 400
            : 500;
  sendProxyError(res, status, publicError.code, publicError.message);
}

function sendProxyError(
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
): void {
  sendJson(res, status, { error: { code, message } });
}

function sendSessionNotFound(res: ServerResponse): void {
  sendJson(res, 404, {
    jsonrpc: '2.0',
    error: { code: -32001, message: 'Session not found' },
    id: null,
  });
}

function proxyChallenge(context: ManagedProxyContext): string {
  const resource = getOAuthProtectedResourceMetadataUrl(
    new URL(context.config.http.path, context.config.portal.publicBaseUrl),
  );
  return `Bearer realm="nova-mcp", resource_metadata="${resource}"`;
}

function isAllowedOrigin(origin: string, config: AppConfig): boolean {
  try {
    return new URL(origin).origin === new URL(config.portal.publicBaseUrl).origin;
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
    'authorization, content-type, mcp-session-id, mcp-protocol-version, last-event-id',
  );
  res.setHeader('access-control-expose-headers', 'mcp-session-id, mcp-protocol-version');
  res.setHeader('access-control-max-age', '600');
}

function isPrematureClose(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ERR_STREAM_PREMATURE_CLOSE'
  );
}
