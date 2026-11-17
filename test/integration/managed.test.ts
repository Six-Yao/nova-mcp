import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { Pool } from 'pg';

import { Logger } from '../../src/core/api.js';
import { runMigrations, Store } from '../../src/persistence/api.js';

/**
 * Exercises the managed-MCP statements against a disposable PostgreSQL. The
 * schema suite only proves migrations apply; this suite proves catalog,
 * installation, session and revocation queries actually run.
 */
const databaseUrl = process.env.NOVA_TEST_DATABASE_URL;
const skip = databaseUrl
  ? false
  : 'set NOVA_TEST_DATABASE_URL to a disposable PostgreSQL database';

function silence(): Logger {
  return new Logger('error', { write: () => undefined });
}

test('managed installations and sessions are isolated per user for a shared OAuth client', { skip }, async () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  try {
    await runMigrations(pool, silence());
    const store = new Store(pool);
    const usernames = [`it-owner-${randomUUID()}`, `it-other-${randomUUID()}`];
    const users = await pool.query<{ id: string }>(
      `insert into nova.users (username, display_name)
       values ($1, 'installation owner'), ($2, 'other user')
       returning id`,
      usernames,
    );
    const [ownerId, otherId] = users.rows.map((row) => row.id);
    assert.ok(ownerId);
    assert.ok(otherId);

    const slug = `it-${randomUUID().slice(0, 8)}`;
    const mcp = await store.upsertManagedMcp({
      slug,
      name: 'Ownership MCP',
      description: 'per-user ownership',
      audience: `it.${slug}`,
      upstreamUrl: 'https://mcp.example.test/mcp',
      allowedScopes: [],
      requiredAttributes: {},
      status: 'published',
    });
    const principalId = `shared-${randomUUID()}`;
    const ownerInstallation = await store.installManagedMcp({
      managedMcpId: mcp.id,
      userId: ownerId,
      principalKind: 'oauth_client',
      principalId,
      scopes: [],
    });
    const otherInstallation = await store.installManagedMcp({
      managedMcpId: mcp.id,
      userId: otherId,
      principalKind: 'oauth_client',
      principalId,
      scopes: [],
    });
    assert.notEqual(ownerInstallation.id, otherInstallation.id);
    assert.equal(ownerInstallation.user_id, ownerId);
    assert.equal(otherInstallation.user_id, otherId);
    assert.equal(
      (await store.findActiveInstallation(mcp.id, 'oauth_client', principalId, ownerId))?.id,
      ownerInstallation.id,
    );
    assert.equal(
      (await store.findActiveInstallation(mcp.id, 'oauth_client', principalId, otherId))?.id,
      otherInstallation.id,
    );
    const ownerList = await store.listInstallationsForUser(ownerId);
    assert.equal(ownerList.length, 1);
    assert.equal(ownerList[0]?.id, ownerInstallation.id);
    assert.equal(ownerList[0]?.mcpSlug, slug);
    assert.equal(ownerList[0]?.mcpName, 'Ownership MCP');
    assert.equal(ownerList[0]?.mcpDescription, 'per-user ownership');
    assert.equal((await store.listInstallationsForUser(otherId))[0]?.id, otherInstallation.id);

    const ownerToken = Buffer.from(`it-owner-${randomUUID()}`);
    const otherToken = Buffer.from(`it-other-${randomUUID()}`);
    const expiresAt = new Date(Date.now() + 60_000);
    for (const [tokenHash, userId] of [
      [ownerToken, ownerId],
      [otherToken, otherId],
    ] as const) {
      await store.createManagedMcpSession({
        id: randomUUID(),
        tokenHash,
        managedMcpId: mcp.id,
        userId,
        agentSessionId: null,
        oauthClientId: principalId,
        principalKind: 'oauth_client',
        principalId,
        upstreamSessionSealed: 'sealed',
        expiresAt,
      });
    }

    // Revoking one user's installation must not revoke another user's install
    // or delete their live proxy sessions.
    assert.equal(
      await store.revokeManagedMcpInstallation(mcp.id, 'oauth_client', principalId, ownerId),
      true,
    );
    assert.equal(
      await store.findActiveInstallation(mcp.id, 'oauth_client', principalId, ownerId),
      null,
    );
    assert.equal(
      (await store.findActiveInstallation(mcp.id, 'oauth_client', principalId, otherId))?.id,
      otherInstallation.id,
    );
    assert.equal(await store.findManagedMcpSession(ownerToken, mcp.id), null);
    assert.ok(await store.findManagedMcpSession(otherToken, mcp.id));
    assert.equal(
      await store.revokeManagedMcpInstallation(mcp.id, 'oauth_client', principalId, ownerId),
      false,
    );
    assert.ok(await store.findManagedMcpSession(otherToken, mcp.id));

    await pool.query('delete from nova.managed_mcps where id = $1', [mcp.id]);
    await pool.query('delete from nova.users where id = any($1::uuid[])', [[ownerId, otherId]]);
  } finally {
    await pool.end();
  }
});

test('managed MCPs install and revoke per principal', { skip }, async () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  try {
    await runMigrations(pool, silence());
    const store = new Store(pool);

    const user = await pool.query<{ id: string }>(
      `insert into nova.users (username, display_name)
       values ($1, 'managed integration test')
       returning id`,
      [`it-${randomUUID()}`],
    );
    const userId = user.rows[0]?.id;
    assert.ok(userId);

    const slug = `it-${randomUUID().slice(0, 8)}`;
    const audience = `it.${slug}`;
    const created = await store.upsertManagedMcp({
      slug,
      name: 'Integration MCP',
      description: 'statement coverage',
      audience,
      upstreamUrl: 'https://mcp.example.test/mcp',
      allowedScopes: ['read'],
      requiredAttributes: { affiliation: ['student'] },
      status: 'published',
    });
    assert.equal(created.slug, slug);
    assert.deepEqual(created.requiredAttributes, { affiliation: ['student'] });
    assert.ok((await store.listPublishedManagedMcps()).some((item) => item.slug === slug));
    assert.equal((await store.findManagedMcpByAudience(audience))?.id, created.id);

    const updated = await store.upsertManagedMcp({
      slug,
      name: 'Integration MCP v2',
      description: 'updated',
      audience,
      upstreamUrl: 'https://mcp.example.test/mcp',
      allowedScopes: ['read', 'write'],
      requiredAttributes: {},
      status: 'published',
    });
    assert.equal(updated.id, created.id);
    assert.equal(updated.name, 'Integration MCP v2');
    assert.deepEqual(updated.allowedScopes, ['read', 'write']);

    const installation = await store.installManagedMcp({
      managedMcpId: created.id,
      userId,
      principalKind: 'oauth_client',
      principalId: 'it-client',
      scopes: ['read'],
    });
    assert.equal(installation.user_id, userId);
    assert.equal(
      (await store.findActiveInstallation(created.id, 'oauth_client', 'it-client', userId))?.id,
      installation.id,
    );
    assert.equal(await store.findActiveInstallation(created.id, 'agent', 'it-client', userId), null);

    const raw = `it-token-${randomUUID()}`;
    const tokenHash = Buffer.from(raw);
    const session = await store.createManagedMcpSession({
      id: randomUUID(),
      tokenHash,
      managedMcpId: created.id,
      userId,
      agentSessionId: null,
      oauthClientId: 'it-client',
      principalKind: 'oauth_client',
      principalId: 'it-client',
      upstreamSessionSealed: 'sealed',
      expiresAt: new Date(Date.now() + 60_000),
    });
    assert.equal(session.managed_mcp_id, created.id);
    assert.equal((await store.findManagedMcpSession(tokenHash, created.id))?.id, session.id);

    assert.equal(
      await store.revokeManagedMcpInstallation(created.id, 'oauth_client', 'it-client', userId),
      true,
    );
    assert.equal(
      await store.findActiveInstallation(created.id, 'oauth_client', 'it-client', userId),
      null,
    );
    assert.equal(await store.findManagedMcpSession(tokenHash, created.id), null);
    assert.equal(
      await store.revokeManagedMcpInstallation(created.id, 'oauth_client', 'it-client', userId),
      false,
    );

    // Reinitializing an Agent transport after logout/login must be able to
    // replace stale gateway sessions keyed by the same raw transport token.
    const agent = await pool.query<{ id: string }>(
      `insert into nova.agents (user_id, name) values ($1, 'Cleanup Agent') returning id`,
      [userId],
    );
    const agentId = agent.rows[0]?.id;
    assert.ok(agentId);
    const sessionIds = await pool.query<{ id: string }>(
      `insert into nova.agent_sessions (session_hash, user_id, agent_id, expires_at)
       values ($1, $3, $4, now() + interval '1 hour'),
              ($2, $3, $4, now() + interval '1 hour')
       returning id`,
      [randomBytes(16), randomBytes(16), userId, agentId],
    );
    const [firstAgentSession, secondAgentSession] = sessionIds.rows.map((row) => row.id);
    assert.ok(firstAgentSession);
    assert.ok(secondAgentSession);
    const firstAgentToken = Buffer.from(`it-agent-${randomUUID()}`);
    const secondAgentToken = Buffer.from(`it-agent-${randomUUID()}`);
    for (const [tokenHash, agentSessionId] of [
      [firstAgentToken, firstAgentSession],
      [secondAgentToken, secondAgentSession],
    ] as const) {
      await store.createManagedMcpSession({
        id: randomUUID(),
        tokenHash,
        managedMcpId: created.id,
        userId,
        agentSessionId,
        oauthClientId: null,
        principalKind: 'agent',
        principalId: agentId,
        upstreamSessionSealed: null,
        expiresAt: new Date(Date.now() + 60_000),
      });
    }
    assert.equal(await store.deleteManagedMcpSessionsForAgentSession(firstAgentSession), 1);
    assert.equal(await store.findManagedMcpSession(firstAgentToken, created.id), null);
    assert.ok(await store.findManagedMcpSession(secondAgentToken, created.id));

    await pool.query('delete from nova.managed_mcps where id = $1', [created.id]);
    await pool.query('delete from nova.users where id = $1', [userId]);
  } finally {
    await pool.end();
  }
});
