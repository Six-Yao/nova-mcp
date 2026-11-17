import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { after, before, test } from 'node:test';
import { Logger, NovaError, type AppConfig, type AuthContext } from '../../src/core/api.js';
import type {
  ManagedMcpAccess,
  ManagedMcpAssertion,
  ManagedMcpTarget,
  ManagedProxySession,
  SessionService,
} from '../../src/auth/api.js';
import type { OAuthService } from '../../src/oauth/api.js';
import { handleManagedMcpProxy } from '../../src/mcp/api.js';

const ACCESS_TOKEN = 'nova_oat_managed-proxy-test-token';
const GATEWAY_SESSION = 'nova_mps_managed-proxy-session-token';
const UPSTREAM_SESSION = 'upstream-session-1';
const TARGET: ManagedMcpTarget = {
  id: 'mcp-1',
  slug: 'calendar',
  name: '校历',
  description: '课程与校历查询',
  audience: 'calendar',
  allowedScopes: ['calendar:read', 'calendar:write'],
  requiredAttributes: {},
  upstreamUrl: '',
  status: 'published',
};
const ACCESS: ManagedMcpAccess = {
  target: TARGET,
  principalKind: 'oauth_client',
  principalId: 'client-1',
  scopes: ['calendar:read'],
  installationId: 'install-1',
};
const AUTH: AuthContext = {
  user: {
    id: 'user-1',
    username: 'test',
    display_name: '测试用户',
  },
  agentSession: null,
  method: 'oauth',
  oauthClientId: 'client-1',
};

interface SeenRequest {
  headers: IncomingMessage['headers'];
  body: string;
}

let upstream: Server;
let gateway: Server;
let upstreamBase = '';
let gatewayBase = '';
let seen: SeenRequest[] = [];
let installed = true;
let oauthFailure: Error | null = null;
let bindFailure = false;

before(async () => {
  upstream = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += String(chunk);
    seen.push({ headers: req.headers, body });
    res.writeHead(200, {
      'content-type': 'application/json',
      'mcp-session-id': UPSTREAM_SESSION,
    });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }));
  });
  await listen(upstream);
  const address = upstream.address();
  assert.ok(address && typeof address === 'object');
  upstreamBase = `http://127.0.0.1:${address.port}`;
  TARGET.upstreamUrl = `${upstreamBase}/mcp`;

  const service = {
    async findManagedMcpTarget() {
      return TARGET;
    },
    async authorizeManagedMcp() {
      if (!installed) throw new NovaError('ACCESS_DENIED', 'not installed');
      return ACCESS;
    },
    async assertionForManagedMcp(): Promise<ManagedMcpAssertion> {
      return {
        assertion: 'signed-assertion',
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        keyId: 'test-key',
        audience: TARGET.audience,
        scopes: ACCESS.scopes,
        agentId: 'oauth:client-1',
        managedMcpId: TARGET.id,
      };
    },
    async findManagedProxySession(
      _context: AuthContext,
      _target: ManagedMcpTarget,
      raw: string,
    ): Promise<ManagedProxySession | null> {
      if (raw !== GATEWAY_SESSION) return null;
      return { raw, upstreamSessionId: UPSTREAM_SESSION };
    },
    async bindManagedProxySession(
      _context: AuthContext,
      _target: ManagedMcpTarget,
      raw: string | null,
      upstreamSessionId: string | null,
    ): Promise<ManagedProxySession> {
      if (bindFailure) throw new Error('database unavailable');
      return { raw: raw ?? GATEWAY_SESSION, upstreamSessionId };
    },
    async closeManagedProxySession() {},
  } as unknown as SessionService;

  const oauth = {
    async authenticate(token: string) {
      if (oauthFailure) throw oauthFailure;
      if (token !== ACCESS_TOKEN) throw new NovaError('AUTH_REQUIRED', 'invalid');
      return AUTH;
    },
  } as unknown as OAuthService;

  const config = {
    http: { path: '/mcp', host: '127.0.0.1', port: 0 },
    portal: { publicBaseUrl: 'http://127.0.0.1:3927' },
  } as unknown as AppConfig;

  gateway = createServer((req, res) => {
    void handleManagedMcpProxy(req, res, 'calendar', {
      config,
      service,
      logger: new Logger('error'),
      oauth,
    }).catch(() => {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Internal error.' } }));
      } else {
        res.destroy();
      }
    });
  });
  await listen(gateway);
  const gatewayAddress = gateway.address();
  assert.ok(gatewayAddress && typeof gatewayAddress === 'object');
  gatewayBase = `http://127.0.0.1:${gatewayAddress.port}`;
});

after(async () => {
  await close(gateway);
  await close(upstream);
});

test('an unauthenticated proxy request gets an OAuth challenge', async () => {
  const response = await fetch(`${gatewayBase}/mcp/calendar`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: initializeBody(),
  });
  assert.equal(response.status, 401);
  assert.match(response.headers.get('www-authenticate') ?? '', /resource_metadata=/);
});

test('initialize creates a gateway session and injects only the assertion upstream', async () => {
  seen = [];
  const response = await fetch(`${gatewayBase}/mcp/calendar`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${ACCESS_TOKEN}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: initializeBody(),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('mcp-session-id'), GATEWAY_SESSION);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.headers.authorization, 'Bearer signed-assertion');
  assert.equal(seen[0]?.headers['x-nova-mcp-slug'], 'calendar');
  assert.equal(seen[0]?.headers['mcp-session-id'], undefined);
  assert.equal(seen[0]?.body, initializeBody());
});

test('the next request resumes the upstream session without exposing its id', async () => {
  seen = [];
  const response = await fetch(`${gatewayBase}/mcp/calendar`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${ACCESS_TOKEN}`,
      'content-type': 'application/json',
      'mcp-session-id': GATEWAY_SESSION,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
  });
  assert.equal(response.status, 200);
  assert.equal(seen[0]?.headers['mcp-session-id'], UPSTREAM_SESSION);
  assert.equal(response.headers.get('mcp-session-id'), GATEWAY_SESSION);
});

test('an unknown gateway session is rejected before contacting upstream', async () => {
  seen = [];
  const response = await fetch(`${gatewayBase}/mcp/calendar`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${ACCESS_TOKEN}`,
      'content-type': 'application/json',
      'mcp-session-id': 'nova_mps_unknown-session-token',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
  });
  assert.equal(response.status, 404);
  assert.equal(seen.length, 0);
});

test('uninstall takes effect on the next proxy request', async () => {
  installed = false;
  try {
    const response = await fetch(`${gatewayBase}/mcp/calendar`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${ACCESS_TOKEN}`,
        'content-type': 'application/json',
      },
      body: initializeBody(),
    });
    assert.equal(response.status, 403);
  } finally {
    installed = true;
  }
});

function initializeBody(): string {
  return JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test' } },
  });
}

test('a session binding failure fails closed instead of returning an unbound session', async () => {
  bindFailure = true;
  seen = [];
  try {
    const response = await fetch(`${gatewayBase}/mcp/calendar`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${ACCESS_TOKEN}`,
        'content-type': 'application/json',
      },
      body: initializeBody(),
    });
    assert.equal(response.status, 502);
    assert.equal(response.headers.get('mcp-session-id'), null);
    assert.equal(seen.length, 1);
  } finally {
    bindFailure = false;
  }
});

test('an unexpected authentication failure is a 500, not a login challenge', async () => {
  oauthFailure = new Error('database unavailable');
  try {
    const response = await fetch(`${gatewayBase}/mcp/calendar`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${ACCESS_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(response.status, 500);
    assert.equal(response.headers.get('www-authenticate'), null);
  } finally {
    oauthFailure = null;
  }
});

async function listen(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
}

async function close(server: Server): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
