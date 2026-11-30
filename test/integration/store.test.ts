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
