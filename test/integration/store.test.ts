import assert from "node:assert/strict";
import test from "node:test";
import {
  createKeyRing,
  createSilentLogger,
  encryptSecret,
  hmacToken,
  randomId,
} from "../../src/core/api.js";
import { createPool, createStore, runMigrations } from "../../src/persistence/api.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const keyRing = createKeyRing(Buffer.alloc(32, 8));

test(
  "store migrates, supersedes NJU sessions and rotates refresh tokens atomically",
  { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set" },
  async () => {
    const pool = createPool(databaseUrl!);
    const store = createStore(pool);
    try {
      await runMigrations(pool, { logger: createSilentLogger() });
      const now = new Date();
      const user = await store.findOrCreateUser({
        njuSub: `test-${randomId()}`,
        identity: { affiliation: ["student"] },
        now,
      });
      const firstId = randomId();
      const first = await store.activateNjuSession({
        sessionId: firstId,
        userId: user.id,
        castgcEnvelope: encryptSecret(keyRing.castgc, "CASTGC-1", firstId),
        authTime: now,
        now,
      });
      assert.equal(first.status, "active");
      const secondId = randomId();
      await store.activateNjuSession({
        sessionId: secondId,
        userId: user.id,
        castgcEnvelope: encryptSecret(keyRing.castgc, "CASTGC-2", secondId),
        authTime: new Date(now.getTime() + 1000),
        now: new Date(now.getTime() + 1000),
      });
      assert.equal((await store.getNjuSessionById(firstId))?.status, "superseded");
      assert.equal((await store.requireActiveNjuSession(user.id)).id, secondId);

      const client = await store.createOAuthClient({
        clientId: `nova_client_${randomId()}`,
        clientSecretHash: null,
        clientName: "integration",
        redirectUris: ["http://localhost:3000/cb"],
        grantTypes: ["authorization_code", "refresh_token"],
        tokenEndpointAuthMethod: "none",
        now,
      });
      const familyId = randomId();
      const oldRefreshId = randomId();
      await store.createOAuthToken({
        id: oldRefreshId,
        tokenHash: hmacToken(keyRing.tokenHmac, "old-refresh"),
        kind: "refresh",
        clientId: client.clientId,
        userId: user.id,
        scope: ["nju-academic:read"],
        familyId,
        expiresAt: new Date(now.getTime() + 60_000),
        now,
      });
      const accessId = randomId();
      const refreshId = randomId();
      const rotated = await store.rotateOAuthTokens({
        oldRefreshId,
        access: {
          id: accessId,
          tokenHash: hmacToken(keyRing.tokenHmac, "new-access"),
          clientId: client.clientId,
          userId: user.id,
          scope: ["nju-academic:read"],
          familyId,
          expiresAt: new Date(now.getTime() + 60_000),
        },
        refresh: {
          id: refreshId,
          tokenHash: hmacToken(keyRing.tokenHmac, "new-refresh"),
          clientId: client.clientId,
          userId: user.id,
          scope: ["nju-academic:read"],
          familyId,
          expiresAt: new Date(now.getTime() + 60_000),
        },
        now,
      });
      assert.equal(rotated, true);
      assert.equal(
        (await store.getOAuthTokenByHash(hmacToken(keyRing.tokenHmac, "old-refresh")))
          ?.replacedBy,
        refreshId,
      );
      assert.equal(
        (await store.getOAuthTokenByHash(hmacToken(keyRing.tokenHmac, "new-access")))
          ?.kind,
        "access",
      );
      assert.deepEqual(
        await store.listOAuthGrantScopes(user.id, client.clientId, now),
        ["nju-academic:read"],
      );
    } finally {
      await store.close();
    }
  },
);

test(
  "agent transport cannot be rebound to another user",
  { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set" },
  async () => {
    const pool = createPool(databaseUrl!);
    const store = createStore(pool);
    try {
      await runMigrations(pool, { logger: createSilentLogger() });
      const now = new Date();
      const userA = await store.findOrCreateUser({
        njuSub: `agent-a-${randomId()}`,
        identity: {},
        now,
      });
      const userB = await store.findOrCreateUser({
        njuSub: `agent-b-${randomId()}`,
        identity: {},
        now,
      });
      const agentA = await store.findOrCreateAgent({
        userId: userA.id,
        clientName: "agent-a",
        now,
      });
      const agentB = await store.findOrCreateAgent({
        userId: userB.id,
        clientName: "agent-b",
        now,
      });
      const transport = await store.createAgentSession({
        tokenHash: hmacToken(keyRing.tokenHmac, `transport-${randomId()}`),
        clientName: "transport",
        expiresAt: new Date(now.getTime() + 60_000),
        now,
      });
      const expiresAt = new Date(now.getTime() + 60_000);
      assert.ok(
        await store.bindAgentSession({
          id: transport.id,
          userId: userA.id,
          agentId: agentA.id,
          now,
          expiresAt,
        }),
      );
      assert.equal(
        await store.bindAgentSession({
          id: transport.id,
          userId: userB.id,
          agentId: agentB.id,
          now,
          expiresAt,
        }),
        null,
      );
      const stored = await store.getAgentSessionById(transport.id);
      assert.equal(stored?.userId, userA.id);
      assert.equal(stored?.agentId, agentA.id);
    } finally {
      await store.close();
    }
  },
);

test(
  "OAuth device labels are user-scoped and client revocation clears grants",
  { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set" },
  async () => {
    const pool = createPool(databaseUrl!);
    const store = createStore(pool);
    try {
      await runMigrations(pool, { logger: createSilentLogger() });
      const now = new Date();
      const userA = await store.findOrCreateUser({
        njuSub: `oauth-a-${randomId()}`,
        identity: {},
        now,
      });
      const userB = await store.findOrCreateUser({
        njuSub: `oauth-b-${randomId()}`,
        identity: {},
        now,
      });
      const client = await store.createOAuthClient({
        clientId: `nova_client_${randomId()}`,
        clientSecretHash: null,
        clientName: "Shared Name",
        redirectUris: ["http://localhost:3000/cb"],
        grantTypes: ["authorization_code", "refresh_token"],
        tokenEndpointAuthMethod: "none",
        now,
      });
      await store.upsertOAuthClientLabel({
        userId: userA.id,
        clientId: client.clientId,
        deviceLabel: "User A Laptop",
        now,
      });
      await store.upsertOAuthClientLabel({
        userId: userB.id,
        clientId: client.clientId,
        deviceLabel: "User B Desktop",
        now,
      });
      await store.createOAuthToken({
        id: randomId(),
        tokenHash: hmacToken(keyRing.tokenHmac, `label-token-${randomId()}`),
        kind: "access",
        clientId: client.clientId,
        userId: userA.id,
        scope: ["nju-academic:read"],
        familyId: randomId(),
        expiresAt: new Date(now.getTime() + 60_000),
        now,
      });
      await store.createOAuthToken({
        id: randomId(),
        tokenHash: hmacToken(keyRing.tokenHmac, `label-token-${randomId()}`),
        kind: "access",
        clientId: client.clientId,
        userId: userB.id,
        scope: ["nju-academic:read"],
        familyId: randomId(),
        expiresAt: new Date(now.getTime() + 60_000),
        now,
      });
      assert.deepEqual(await store.listOAuthClientGrantsForUser(userA.id), [{
        clientId: client.clientId,
        clientName: "Shared Name",
        deviceLabel: "User A Laptop",
      }]);
      assert.deepEqual(await store.listOAuthClientGrantsForUser(userB.id), [{
        clientId: client.clientId,
        clientName: "Shared Name",
        deviceLabel: "User B Desktop",
      }]);

      const codeHash = hmacToken(keyRing.tokenHmac, `label-code-${randomId()}`);
      await store.createAuthorizationCode({
        codeHash,
        clientId: client.clientId,
        userId: userA.id,
        redirectUri: "http://localhost:3000/cb",
        codeChallenge: "a".repeat(43),
        codeChallengeMethod: "S256",
        scope: ["nju-academic:read"],
        expiresAt: new Date(now.getTime() + 60_000),
        now,
      });
      await store.invalidateAuthorizationCodesForClient(
        userA.id,
        client.clientId,
        now,
      );
      assert.equal(
        await store.consumeAuthorizationCode({
          codeHash,
          clientId: client.clientId,
          redirectUri: "http://localhost:3000/cb",
          now,
        }),
        null,
      );

      const mcp = await store.upsertManagedMcp({
        slug: `oauth-revoke-${randomId().slice(0, 8)}`,
        name: "OAuth Revoke",
        audience: `oauth-revoke-${randomId()}`,
        upstreamUrl: "https://upstream.example/mcp",
        description: "",
        allowedScopes: ["nju-academic:read"],
        requiredAttributes: {},
        status: "published",
        now,
      });
      const principal = { kind: "oauth_client" as const, id: client.clientId };
      const installA = await store.upsertInstallation({
        userId: userA.id,
        principal,
        managedMcpId: mcp.id,
        scopes: ["nju-academic:read"],
        now,
      });
      const installB = await store.upsertInstallation({
        userId: userB.id,
        principal,
        managedMcpId: mcp.id,
        scopes: ["nju-academic:read"],
        now,
      });
      const sessionA = `session-a-${randomId()}`;
      const sessionB = `session-b-${randomId()}`;
      const expiresAt = new Date(now.getTime() + 60_000);
      for (const [userId, installationId, sessionHash] of [
        [userA.id, installA.id, sessionA],
        [userB.id, installB.id, sessionB],
      ] as const) {
        await store.putManagedSession({
          sessionHash,
          managedMcpId: mcp.id,
          installationId,
          userId,
          principal,
          upstreamSessionEnvelope: "v1.test",
          expiresAt,
          now,
        });
      }

      await store.revokeManagedMcpForOAuthClient({
        userId: userA.id,
        clientId: client.clientId,
        now,
      });

      assert.ok((await store.getInstallationById(installA.id))?.revokedAt);
      assert.equal((await store.getInstallationById(installB.id))?.revokedAt, null);
      assert.ok((await store.getManagedSessionByHash(sessionA))?.revokedAt);
      assert.equal((await store.getManagedSessionByHash(sessionB))?.revokedAt, null);

      await store.deleteOAuthClientLabel(userA.id, client.clientId);
      assert.equal(
        (await store.listOAuthClientGrantsForUser(userA.id))[0]?.deviceLabel,
        "Shared Name",
      );
    } finally {
      await store.close();
    }
  },
);

test(
  "audit event details persist as structured JSON",
  { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set" },
  async () => {
    const pool = createPool(databaseUrl!);
    const store = createStore(pool);
    try {
      await runMigrations(pool, { logger: createSilentLogger() });
      const now = new Date();
      const user = await store.findOrCreateUser({
        njuSub: `audit-${randomId()}`,
        identity: {},
        now,
      });
      await store.recordAudit({
        userId: user.id,
        principal: { kind: "agent", id: "agent-1" },
        event: "browser_session_close",
        managedMcpId: null,
        namespace: "browser",
        resource: null,
        status: "ok",
        durationMs: 5,
        sizeBytes: null,
        errorCode: null,
        details: {
          reason: "idle_timeout",
          network: [{ method: "GET", status: 200 }],
        },
        createdAt: now,
      });
      const result = await pool.query<{
        reason: string;
        network: Array<{ method: string; status: number }>;
      }>(
        `SELECT details->>'reason' AS reason, details->'network' AS network
         FROM nova.audit_events
         WHERE user_id = $1 AND event = 'browser_session_close'
         ORDER BY id DESC
         LIMIT 1`,
        [user.id],
      );
      assert.equal(result.rows[0]?.reason, "idle_timeout");
      assert.deepEqual(result.rows[0]?.network, [
        { method: "GET", status: 200 },
      ]);
    } finally {
      await store.close();
    }
  },
);
