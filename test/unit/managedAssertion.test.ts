import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AesGcmSecretBox, AssertionSigner, Logger, NovaError, TokenManager, type AppConfig, type AuthContext } from '../../src/core/api.js';
import { SessionService } from '../../src/auth/api.js';
import type { ManagedMcpRecord, SessionRecord, UserRecord } from '../../src/persistence/api.js';
import type { NjuCasClient } from '../../src/auth/cas/client.js';

const MASTER_KEY = Buffer.alloc(32, 7);
const USER: UserRecord = {
  id: 'user-1',
  username: 'student',
  display_name: '测试用户',
  status: 'active',
};
const SESSION: SessionRecord = {
  id: 'nju-session-1',
  user_id: USER.id,
  castgc_sealed: null,
  source: 'password',
  status: 'active',
  cookie_expires_at: null,
  issued_at: new Date('2026-01-01T00:00:00Z'),
  last_verified_at: null,
  last_error_code: null,
  last_error_message: null,
  failure_count: 0,
};
const TARGET: ManagedMcpRecord = {
  id: 'managed-1',
  slug: 'calendar',
  name: '校历',
  description: '课程与校历查询',
  audience: 'calendar',
  upstreamUrl: 'https://calendar.invalid/mcp',
  allowedScopes: ['calendar:read', 'calendar:write'],
  requiredAttributes: {},
  status: 'published',
};
const AGENT_AUTH: AuthContext = {
  user: USER,
  agentSession: {
    id: 'agent-session-1',
    agent_id: 'agent-1',
    client_name: 'Test Agent',
    client_version: '1.0.0',
  },
  method: 'agent-session',
};
const OAUTH_AUTH: AuthContext = {
  user: USER,
  agentSession: null,
  method: 'oauth',
  oauthClientId: 'client-1',
};

interface HarnessOptions {
  installed?: boolean;
  installedScopes?: string[];
  identity?: Record<string, string | string[]>;
  requiredAttributes?: Record<string, string[]>;
  status?: 'published' | 'disabled';
  staleBinding?: boolean;
}

function harness(options: HarnessOptions = {}) {
  const target: ManagedMcpRecord = {
    ...TARGET,
    requiredAttributes: options.requiredAttributes ?? {},
    status: options.status ?? 'published',
  };
  const installation = {
    id: 'install-1',
    managed_mcp_id: target.id,
    user_id: USER.id,
    principal_kind: 'agent' as const,
    principal_id: 'agent-1',
    scopes: options.installedScopes ?? ['calendar:read'],
    installed_at: new Date(),
    revoked_at: null,
  };
  const events: string[] = [];
  const state = {
    cleanupCalls: 0,
    created: null as Record<string, unknown> | null,
  };
  const store = {
    async getUser(userId: string) {
      return userId === USER.id ? USER : null;
    },
    async getLiveSession(userId: string) {
      return userId === USER.id ? SESSION : null;
    },
    async getUserIdentity(userId: string) {
      return userId === USER.id ? (options.identity ?? {}) : {};
    },
    async findManagedMcpByAudience(audience: string) {
      return audience === target.audience ? target : null;
    },
    async findManagedMcpBySlug(slug: string) {
      return slug === target.slug ? target : null;
    },
    async findActiveInstallation() {
      return options.installed === false ? null : installation;
    },
    async findManagedMcpSession() {
      if (!options.staleBinding) return null;
      return {
        id: 'old-session',
        token_hash: Buffer.alloc(0),
        managed_mcp_id: target.id,
        user_id: 'old-user',
        agent_session_id: AGENT_AUTH.agentSession?.id ?? null,
        oauth_client_id: null,
        principal_kind: 'agent' as const,
        principal_id: 'old-agent',
        upstream_session_sealed: null,
        created_at: new Date(),
        last_used_at: new Date(),
        expires_at: new Date(Date.now() + 60_000),
      };
    },
    async deleteManagedMcpSessionsForAgentSession() {
      state.cleanupCalls += 1;
      return 1;
    },
    async createManagedMcpSession(input: Record<string, unknown>) {
      state.created = input;
      return input;
    },
    async recordEvent(input: { eventType: string }) {
      events.push(input.eventType);
    },
  };
  const config = {
    auth: { assertionIssuer: 'https://nova.invalid' },
    portal: { publicBaseUrl: 'https://nova.invalid' },
  } as unknown as AppConfig;
  const service = new SessionService({
    config,
    store: store as never,
    cas: {} as NjuCasClient,
    tokens: new TokenManager(MASTER_KEY),
    secrets: new AesGcmSecretBox(MASTER_KEY),
    signer: new AssertionSigner(MASTER_KEY),
    logger: new Logger('error', { write() {} }),
  });
  return { service, events, state };
}

function claimsOf(assertion: string): Record<string, unknown> {
  const payload = assertion.split('.')[1];
  assert.ok(payload);
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
}

function isCode(code: string) {
  return (error: unknown) => error instanceof NovaError && error.code === code;
}

test('managed assertion rejects an unregistered audience', async () => {
  const { service } = harness();
  await assert.rejects(
    () => service.assertion(AGENT_AUTH, { audience: 'unknown' }),
    isCode('INVALID_INPUT'),
  );
});

test('managed assertion rejects a registered MCP that is not installed', async () => {
  const { service, events } = harness({ installed: false });
  await assert.rejects(
    () => service.assertion(AGENT_AUTH, { audience: TARGET.audience }),
    isCode('ACCESS_DENIED'),
  );
  assert.ok(events.includes('managed_mcp_denied'));
});

test('managed assertion rejects a disabled MCP', async () => {
  const { service } = harness({ status: 'disabled' });
  await assert.rejects(
    () => service.assertion(AGENT_AUTH, { audience: TARGET.audience }),
    isCode('ACCESS_DENIED'),
  );
});

test('managed assertion rejects scope escalation and malformed scopes', async () => {
  const { service } = harness();
  await assert.rejects(
    () => service.assertion(AGENT_AUTH, { audience: TARGET.audience, scopes: ['calendar:write'] }),
    isCode('ACCESS_DENIED'),
  );
  await assert.rejects(
    () => service.assertion(AGENT_AUTH, { audience: TARGET.audience, scopes: ['not a scope'] }),
    isCode('INVALID_INPUT'),
  );
});

test('managed assertion enforces required identity attributes on every use', async () => {
  const { service, events } = harness({
    requiredAttributes: { affiliation: ['faculty', 'staff'] },
    identity: { affiliation: ['student'] },
  });
  await assert.rejects(
    () => service.assertion(AGENT_AUTH, { audience: TARGET.audience }),
    isCode('ACCESS_DENIED'),
  );
  assert.ok(events.includes('managed_mcp_denied'));
});

test('managed assertion matches any listed value for an attribute key', async () => {
  const { service } = harness({
    requiredAttributes: { affiliation: ['faculty', 'student'] },
    identity: { affiliation: ['student'] },
  });
  const outcome = await service.assertion(AGENT_AUTH, { audience: TARGET.audience });
  assert.deepEqual(outcome.scopes, ['calendar:read']);
});

test('managed assertion signs only the requested subset of installed scopes', async () => {
  const { service } = harness({ installedScopes: ['calendar:read', 'calendar:write'] });
  const outcome = await service.assertion(AGENT_AUTH, {
    audience: TARGET.audience,
    scopes: ['calendar:read'],
  });
  assert.deepEqual(outcome.scopes, ['calendar:read']);
  assert.equal(claimsOf(outcome.assertion).scope, 'calendar:read');

  const duplicate = await service.assertion(AGENT_AUTH, {
    audience: TARGET.audience,
    scopes: ['calendar:read', 'calendar:read'],
  });
  assert.deepEqual(duplicate.scopes, ['calendar:read']);
});

test('managed assertion signs the persistent Agent and installed scopes', async () => {
  const { service } = harness();
  const outcome = await service.assertion(AGENT_AUTH, { audience: TARGET.audience });
  assert.equal(outcome.audience, TARGET.audience);
  assert.deepEqual(outcome.scopes, ['calendar:read']);
  const claims = claimsOf(outcome.assertion);
  assert.equal(claims.aud, TARGET.audience);
  assert.equal(claims.agent_id, 'agent-1');
  assert.equal(claims.sub, USER.id);
  assert.equal(claims.scope, 'calendar:read');
  assert.equal(claims.iss, 'https://nova.invalid');
});

test('reinitializing an Agent transport clears proxy sessions from its previous identity', async () => {
  const { service, state } = harness({ staleBinding: true });
  const raw = 'nova_sess_0123456789abcdef';
  const bound = await service.bindManagedProxySession(
    AGENT_AUTH,
    TARGET,
    raw,
    'upstream-session-2',
  );
  assert.equal(bound.raw, raw);
  assert.equal(bound.upstreamSessionId, 'upstream-session-2');
  assert.equal(state.cleanupCalls, 1);
  assert.equal(state.created?.userId, USER.id);
  assert.equal(state.created?.principalKind, 'agent');
  assert.equal(state.created?.principalId, 'agent-1');
});

test('managed assertion uses the OAuth client as a separate principal', async () => {
  const { service } = harness();
  const outcome = await service.assertion(OAUTH_AUTH, { audience: TARGET.audience });
  const claims = claimsOf(outcome.assertion);
  assert.equal(claims.agent_id, 'oauth:client-1');
});
