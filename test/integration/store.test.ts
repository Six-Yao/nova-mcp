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
  "Box connections preserve connected credentials across failed provisioning attempts",
  { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set" },
  async () => {
    const pool = createPool(databaseUrl!);
    const store = createStore(pool);
    try {
      await runMigrations(pool, { logger: createSilentLogger() });
      const now = new Date();
      const user = await store.findOrCreateUser({
        njuSub: `box-${randomId()}`,
        identity: {},
        now,
      });

      const connected = await store.saveBoxConnection({
        userId: user.id,
        repoId: "repo-box-1",
        tokenEnvelope: "v1.encrypted-box-token",
        now,
      });
      assert.equal(connected.status, "connected");
      assert.equal(connected.repoId, "repo-box-1");

      const preserved = await store.recordBoxConnectionAttemptFailure({
        userId: user.id,
        errorCode: "BOX_UNAVAILABLE",
        now: new Date(now.getTime() + 1000),
      });
      assert.equal(preserved, null);
      const stillConnected = await store.getBoxConnection(user.id);
      assert.equal(stillConnected?.status, "connected");
      assert.equal(stillConnected?.repoId, "repo-box-1");
      assert.equal(stillConnected?.tokenEnvelope, "v1.encrypted-box-token");

      const rejected = await store.recordBoxConnectionFailure({
        userId: user.id,
        errorCode: "BOX_TOKEN_REJECTED",
        now: new Date(now.getTime() + 2000),
      });
      assert.equal(rejected.status, "failed");
      assert.equal(rejected.repoId, null);
      assert.equal(rejected.tokenEnvelope, null);
      assert.equal(rejected.lastErrorCode, "BOX_TOKEN_REJECTED");

      const updatedFailure = await store.recordBoxConnectionAttemptFailure({
        userId: user.id,
        errorCode: "BOX_UNAVAILABLE",
        now: new Date(now.getTime() + 3000),
      });
      assert.equal(updatedFailure?.status, "failed");
      assert.equal(updatedFailure?.lastErrorCode, "BOX_UNAVAILABLE");

      await store.deleteBoxConnection(user.id);
      assert.equal(await store.getBoxConnection(user.id), null);

      const failedFromAbsent = await store.recordBoxConnectionAttemptFailure({
        userId: user.id,
        errorCode: "BOX_INTERNAL",
        now: new Date(now.getTime() + 4000),
      });
      assert.equal(failedFromAbsent?.status, "failed");
    } finally {
      await store.close();
    }
  },
);

test(
  "file deliveries retry cleanup under a lease and finish idempotently",
  { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set" },
  async () => {
    const pool = createPool(databaseUrl!);
    const store = createStore(pool);
    try {
      await runMigrations(pool, { logger: createSilentLogger() });
      const now = new Date();
      const user = await store.findOrCreateUser({
        njuSub: `delivery-${randomId()}`,
        identity: {},
        now,
      });
      const mcp = await store.upsertManagedMcp({
        slug: `file-${randomId().slice(0, 8)}`,
        name: "File Delivery",
        audience: `file-${randomId()}`,
        upstreamUrl: "https://upstream.example/mcp",
        description: "",
        allowedScopes: ["nova-file:deliver"],
        requiredAttributes: {},
        status: "published",
        now,
      });
      const principal = { kind: "agent" as const, id: randomId() };
      const installation = await store.upsertInstallation({
        userId: user.id,
        principal,
        managedMcpId: mcp.id,
        scopes: ["nova-file:deliver"],
        now,
      });
      const deliveryId = `fd_${randomId()}`;
      const expiresAt = new Date(now.getTime() + 30 * 60 * 1000);
      const created = await store.createFileDelivery({
        id: deliveryId,
        userId: user.id,
        principal,
        managedMcpId: mcp.id,
        installationId: installation.id,
        filename: "report.pdf",
        boxPath: `/nova-deliveries/${deliveryId}/`,
        expiresAt,
        now,
      });
      assert.equal(created.cleanupStatus, "active");

      const firstLease = await store.beginFileDeliveryCleanupForUser({
        userId: user.id,
        id: deliveryId,
        leaseOwner: "cleaner-a",
        leaseMs: 60_000,
        now: new Date(now.getTime() + 3000),
      });
      assert.equal(firstLease?.cleanupStatus, "pending");
      assert.equal(firstLease?.cleanupAttempts, 1);
      assert.equal(
        await store.beginFileDeliveryCleanupForUser({
          userId: user.id,
          id: deliveryId,
          leaseOwner: "cleaner-b",
          leaseMs: 60_000,
          now: new Date(now.getTime() + 4000),
        }),
        null,
      );

      const failedAt = new Date(now.getTime() + 10_000);
      assert.equal(
        await store.markFileDeliveryCleanupFailed({
          id: deliveryId,
          leaseOwner: "cleaner-a",
          errorCode: "UPSTREAM_UNAVAILABLE",
          now: failedAt,
          retryAt: new Date(failedAt.getTime() + 60_000),
        }),
        true,
      );
      assert.equal(
        await store.markFileDeliveryCleanupComplete({
          id: deliveryId,
          leaseOwner: "cleaner-a",
          now: failedAt,
        }),
        false,
      );

      const retryLease = await store.beginFileDeliveryCleanupForUser({
        userId: user.id,
        id: deliveryId,
        leaseOwner: "cleaner-b",
        leaseMs: 60_000,
        now: new Date(failedAt.getTime() + 60_001),
      });
      assert.equal(retryLease?.cleanupAttempts, 2);
      assert.equal(
        await store.markFileDeliveryCleanupComplete({
          id: deliveryId,
          leaseOwner: "cleaner-b",
          now: new Date(failedAt.getTime() + 70_000),
        }),
        true,
      );
      const done = await store.getFileDeliveryForUser(user.id, deliveryId);
      assert.equal(done?.cleanupStatus, "done");
      assert.equal(done?.cleanupErrorCode, null);
      assert.ok(done?.deletedAt);

      const expiredId = `fd_${randomId()}`;
      const expired = await store.createFileDelivery({
        id: expiredId,
        userId: user.id,
        principal,
        managedMcpId: mcp.id,
        installationId: installation.id,
        filename: "expired.pdf",
        boxPath: `/nova-deliveries/${expiredId}/`,
        expiresAt: new Date(now.getTime() + 30 * 60 * 1000),
        now,
      });
      assert.equal(expired.cleanupStatus, "active");
      const cleanerNow = new Date(now.getTime() + 31 * 60 * 1000);
      const leased = await store.leaseFileDeliveriesForCleanup({
        now: cleanerNow,
        leaseOwner: "background",
        leaseMs: 60_000,
        limit: 20,
      });
      assert.ok(leased.some((delivery) => delivery.id === expiredId));
      assert.equal(
        await store.markFileDeliveryCleanupComplete({
          id: expiredId,
          leaseOwner: "background",
          now: cleanerNow,
        }),
        true,
      );
    } finally {
      await store.close();
    }
  },
);
