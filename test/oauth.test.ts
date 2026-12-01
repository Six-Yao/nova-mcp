import assert from "node:assert/strict";
import test from "node:test";
import {
  AppError,
  createKeyRing,
  createSilentLogger,
  pkceChallenge,
  type OAuthAuthorizationCode,
  type OAuthClient,
  type OAuthClientLabel,
  type OAuthTokenRecord,
  type SessionLookup,
} from "../src/core/api.js";
import { OAuthService, validateRedirectUri } from "../src/oauth/api.js";
import type { Store } from "../src/persistence/api.js";
import { njuSession } from "./helpers.js";

const clock = { now: () => new Date() };
const keyRing = createKeyRing(Buffer.alloc(32, 3));

class MemoryOAuthStore {
  clients = new Map<string, OAuthClient>();
  codes = new Map<string, OAuthAuthorizationCode>();
  tokens = new Map<string, OAuthTokenRecord>();
  labels = new Map<string, OAuthClientLabel>();
  clearedCaches: string[] = [];

  async withTransaction<T>(run: (store: Store) => Promise<T>): Promise<T> {
    return run(this as unknown as Store);
  }
  async createOAuthClient(input: Parameters<Store["createOAuthClient"]>[0]) {
    const client: OAuthClient = {
      clientId: input.clientId,
      clientSecretHash: input.clientSecretHash,
      clientName: input.clientName,
      redirectUris: input.redirectUris,
      grantTypes: input.grantTypes,
      tokenEndpointAuthMethod: input.tokenEndpointAuthMethod,
      createdAt: input.now,
      updatedAt: input.now,
    };
    this.clients.set(client.clientId, client);
    return client;
  }
  async getOAuthClient(clientId: string) {
    return this.clients.get(clientId) ?? null;
  }
  async listOAuthClientGrantsForUser(userId: string) {
    const grants = new Map<string, { clientId: string; clientName: string; deviceLabel: string }>();
    const now = clock.now();
    for (const token of this.tokens.values()) {
      if (
        token.userId !== userId ||
        token.revokedAt ||
        token.expiresAt <= now
      ) {
        continue;
      }
      const client = this.clients.get(token.clientId);
      if (!client) continue;
      grants.set(client.clientId, {
        clientId: client.clientId,
        clientName: client.clientName,
        deviceLabel:
          this.labels.get(`${userId}:${client.clientId}`)?.deviceLabel ??
          client.clientName,
      });
    }
    return [...grants.values()];
  }
  async userHasOAuthClient() {
    return true;
  }
  async upsertOAuthClientLabel(input: Parameters<Store["upsertOAuthClientLabel"]>[0]) {
    const key = `${input.userId}:${input.clientId}`;
    const existing = this.labels.get(key);
    const label: OAuthClientLabel = {
      userId: input.userId,
      clientId: input.clientId,
      deviceLabel: input.deviceLabel,
      createdAt: existing?.createdAt ?? input.now,
      updatedAt: input.now,
    };
    this.labels.set(key, label);
    return label;
  }
  async deleteOAuthClientLabel(userId: string, clientId: string) {
    this.labels.delete(`${userId}:${clientId}`);
  }
  async deleteOAuthClientLabelsForUser(userId: string) {
    for (const key of this.labels.keys()) {
      if (key.startsWith(`${userId}:`)) this.labels.delete(key);
    }
  }
  async listOAuthGrantScopes(userId: string, clientId: string, now: Date) {
    const scopes = new Set<string>();
    for (const token of this.tokens.values()) {
      if (
        token.userId === userId &&
        token.clientId === clientId &&
        !token.revokedAt &&
        token.expiresAt > now
      ) {
        for (const scope of token.scope) scopes.add(scope);
      }
    }
    return [...scopes].sort();
  }
  async createAuthorizationCode(input: Parameters<Store["createAuthorizationCode"]>[0]) {
    const code: OAuthAuthorizationCode = {
      codeHash: input.codeHash,
      clientId: input.clientId,
      userId: input.userId,
      redirectUri: input.redirectUri,
      codeChallenge: input.codeChallenge,
      codeChallengeMethod: input.codeChallengeMethod,
      scope: input.scope,
      expiresAt: input.expiresAt,
      consumedAt: null,
      createdAt: input.now,
    };
    this.codes.set(code.codeHash, code);
    return code;
  }
  async consumeAuthorizationCode(input: Parameters<Store["consumeAuthorizationCode"]>[0]) {
    const code = this.codes.get(input.codeHash);
    if (
      !code ||
      code.clientId !== input.clientId ||
      code.redirectUri !== input.redirectUri ||
      code.consumedAt ||
      code.expiresAt <= input.now
    ) {
      return null;
    }
    code.consumedAt = input.now;
    return code;
  }
  async createOAuthToken(input: Parameters<Store["createOAuthToken"]>[0]) {
    const token: OAuthTokenRecord = {
      id: input.id,
      tokenHash: input.tokenHash,
      kind: input.kind,
      clientId: input.clientId,
      userId: input.userId,
      scope: input.scope,
      familyId: input.familyId,
      expiresAt: input.expiresAt,
      revokedAt: null,
      replacedBy: null,
      createdAt: input.now,
    };
    this.tokens.set(token.id, token);
    return token;
  }
  async getOAuthTokenByHash(tokenHash: string) {
    return [...this.tokens.values()].find((token) => token.tokenHash === tokenHash) ?? null;
  }
  async rotateOAuthTokens(input: Parameters<Store["rotateOAuthTokens"]>[0]) {
    const old = this.tokens.get(input.oldRefreshId);
    if (!old || old.revokedAt || old.expiresAt <= input.now) return false;
    old.revokedAt = input.now;
    old.replacedBy = input.refresh.id;
    for (const token of [
      { ...input.access, kind: "access" as const },
      { ...input.refresh, kind: "refresh" as const },
    ]) {
      this.tokens.set(token.id, {
        ...token,
        revokedAt: null,
        replacedBy: null,
        createdAt: input.now,
      });
    }
    return true;
  }
  async revokeOAuthTokenFamily(familyId: string, now: Date) {
    for (const token of this.tokens.values()) {
      if (token.familyId === familyId && !token.revokedAt) token.revokedAt = now;
    }
  }
  async revokeOAuthTokensForUser(userId: string, now: Date) {
    for (const token of this.tokens.values()) {
      if (token.userId === userId && !token.revokedAt) token.revokedAt = now;
    }
  }
  async revokeOAuthTokensForClient(userId: string, clientId: string, now: Date) {
    for (const token of this.tokens.values()) {
      if (token.userId === userId && token.clientId === clientId && !token.revokedAt) {
        token.revokedAt = now;
      }
    }
  }
  async invalidateAuthorizationCodesForUser(userId: string, now: Date) {
    for (const code of this.codes.values()) {
      if (code.userId === userId && !code.consumedAt) code.consumedAt = now;
    }
  }
  async invalidateAuthorizationCodesForClient(
    userId: string,
    clientId: string,
    now: Date,
  ) {
    for (const code of this.codes.values()) {
      if (
        code.userId === userId &&
        code.clientId === clientId &&
        !code.consumedAt
      ) {
        code.consumedAt = now;
      }
    }
  }
  async deleteCacheForUser(userId: string) {
    this.clearedCaches.push(userId);
  }
}

const sessionLookup: SessionLookup = {
  requireActive: async () => njuSession,
};

function service(store: MemoryOAuthStore) {
  return new OAuthService({
    store: store as unknown as Store,
    keyRing,
    clock,
    logger: createSilentLogger(),
    sessionLookup,
    publicBaseUrl: new URL("https://nova.example"),
    accessTokenTtlSeconds: 3600,
    refreshTokenTtlSeconds: 86400,
    codeTtlSeconds: 300,
    supportedScopes: ["nju-academic:read"],
  });
}

test("OAuth authorization code + PKCE + refresh rotation", async () => {
  const store = new MemoryOAuthStore();
  const oauth = service(store);
  const registered = await oauth.registerClient({
    clientName: "Test Client",
    redirectUris: ["http://localhost:4321/callback"],
  });
  const verifier = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~";
  const challenge = pkceChallenge(verifier);

  const authorized = await oauth.authorize({
    clientId: registered.client.clientId,
    redirectUri: "http://localhost:4321/callback",
    responseType: "code",
    scope: "nju-academic:read",
    state: "state-1",
    codeChallenge: challenge,
    codeChallengeMethod: "S256",
    userId: njuSession.userId,
  });
  const redirect = new URL(authorized.redirectUrl);
  assert.equal(redirect.searchParams.get("state"), "state-1");
  const code = redirect.searchParams.get("code");
  assert.ok(code);

  const tokens = await oauth.exchangeCode({
    clientId: registered.client.clientId,
    code,
    redirectUri: "http://localhost:4321/callback",
    codeVerifier: verifier,
  });
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(tokens.scope, "nju-academic:read");

  const access = await oauth.validateAccessToken(tokens.access_token);
  assert.equal(access.userId, njuSession.userId);
  assert.deepEqual(
    await oauth.authorizedScopes(njuSession.userId, registered.client.clientId),
    ["nju-academic:read"],
  );

  const refreshed = await oauth.refresh({
    clientId: registered.client.clientId,
    refreshToken: tokens.refresh_token,
    scope: "nju-academic:read",
  });
  assert.notEqual(refreshed.refresh_token, tokens.refresh_token);

  await assert.rejects(
    () =>
      oauth.refresh({
        clientId: registered.client.clientId,
        refreshToken: tokens.refresh_token,
      }),
    (error: unknown) => error instanceof AppError && error.code === "INVALID_GRANT",
  );
  await assert.rejects(
    () => oauth.validateAccessToken(refreshed.access_token),
    (error: unknown) => error instanceof AppError && error.code === "AUTH_REQUIRED",
  );
});

test("OAuth rejects wrong PKCE verifier and consumes the code", async () => {
  const store = new MemoryOAuthStore();
  const oauth = service(store);
  const registered = await oauth.registerClient({
    clientName: "PKCE Client",
    redirectUris: ["http://localhost:4321/callback"],
  });
  const verifier = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~";
  const authorized = await oauth.authorize({
    clientId: registered.client.clientId,
    redirectUri: "http://localhost:4321/callback",
    responseType: "code",
    scope: "",
    codeChallenge: pkceChallenge(verifier),
    codeChallengeMethod: "S256",
    userId: njuSession.userId,
  });
  const code = new URL(authorized.redirectUrl).searchParams.get("code")!;
  await assert.rejects(
    () =>
      oauth.exchangeCode({
        clientId: registered.client.clientId,
        code,
        redirectUri: "http://localhost:4321/callback",
        codeVerifier: "wrong-verifier-wrong-verifier-wrong-verifier-wrong",
      }),
    (error: unknown) => error instanceof AppError && error.code === "INVALID_GRANT",
  );
  await assert.rejects(
    () =>
      oauth.exchangeCode({
        clientId: registered.client.clientId,
        code,
        redirectUri: "http://localhost:4321/callback",
        codeVerifier: verifier,
      }),
    (error: unknown) => error instanceof AppError && error.code === "INVALID_GRANT",
  );
});

test("redirect URIs require HTTPS except loopback", () => {
  assert.equal(validateRedirectUri("http://localhost:3000/cb").hostname, "localhost");
  assert.throws(() => validateRedirectUri("http://example.com/cb"));
  assert.throws(() => validateRedirectUri("https://example.com/cb#fragment"));
});

test("OAuth enforces the registered authorization code grant", async () => {
  const store = new MemoryOAuthStore();
  const oauth = service(store);
  const registered = await oauth.registerClient({
    clientName: "Refresh Only",
    redirectUris: ["http://localhost:4321/callback"],
    grantTypes: ["refresh_token"],
  });
  const verifier = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~";
  await assert.rejects(
    () =>
      oauth.authorize({
        clientId: registered.client.clientId,
        redirectUri: "http://localhost:4321/callback",
        responseType: "code",
        scope: "",
        codeChallenge: pkceChallenge(verifier),
        codeChallengeMethod: "S256",
        userId: njuSession.userId,
      }),
    (error: unknown) => error instanceof AppError && error.code === "INVALID_REQUEST",
  );
});

test("OAuth metadata advertises only registered data scopes", () => {
  const store = new MemoryOAuthStore();
  const oauth = service(store);
  assert.deepEqual(oauth.metadata().scopes_supported, ["nju-academic:read"]);
  assert.deepEqual(
    oauth.protectedResourceMetadata().scopes_supported,
    ["nju-academic:read"],
  );
});

test("OAuth device labels are normalized and default to the client name", async () => {
  const store = new MemoryOAuthStore();
  const oauth = service(store);
  const registered = await oauth.registerClient({
    clientName: "  Work   Laptop  ",
    redirectUris: ["http://localhost:4321/callback"],
  });
  const verifier = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~";
  const authorize = (deviceLabel?: string) =>
    oauth.authorize({
      clientId: registered.client.clientId,
      redirectUri: "http://localhost:4321/callback",
      responseType: "code",
      scope: "nju-academic:read",
      codeChallenge: pkceChallenge(verifier),
      codeChallengeMethod: "S256",
      userId: njuSession.userId,
      ...(deviceLabel === undefined ? {} : { deviceLabel }),
    });

  await authorize("  Office   Desktop  ");
  assert.equal(
    store.labels.get(`${njuSession.userId}:${registered.client.clientId}`)
      ?.deviceLabel,
    "Office Desktop",
  );

  await authorize("");
  assert.equal(
    store.labels.get(`${njuSession.userId}:${registered.client.clientId}`)
      ?.deviceLabel,
    "Work Laptop",
  );

  const codeCount = store.codes.size;
  await assert.rejects(
    () => authorize("x".repeat(81)),
    (error: unknown) => error instanceof AppError && error.code === "INVALID_INPUT",
  );
  assert.equal(store.codes.size, codeCount);
});

test("OAuth logout invalidates pending codes and removes device labels", async () => {
  const store = new MemoryOAuthStore();
  const oauth = service(store);
  const registered = await oauth.registerClient({
    clientName: "Laptop",
    redirectUris: ["http://localhost:4321/callback"],
  });
  const verifier = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~";
  const authorized = await oauth.authorize({
    clientId: registered.client.clientId,
    redirectUri: "http://localhost:4321/callback",
    responseType: "code",
    scope: "",
    codeChallenge: pkceChallenge(verifier),
    codeChallengeMethod: "S256",
    userId: njuSession.userId,
    deviceLabel: "Laptop",
  });
  const code = new URL(authorized.redirectUrl).searchParams.get("code")!;

  await oauth.revokeUser(njuSession.userId);

  assert.equal(store.labels.size, 0);
  await assert.rejects(
    () =>
      oauth.exchangeCode({
        clientId: registered.client.clientId,
        code,
        redirectUri: "http://localhost:4321/callback",
        codeVerifier: verifier,
      }),
    (error: unknown) => error instanceof AppError && error.code === "INVALID_GRANT",
  );
});

test("OAuth client revocation only clears the current user's client grant", async () => {
  const store = new MemoryOAuthStore();
  const oauth = service(store);
  const first = await oauth.registerClient({
    clientName: "First",
    redirectUris: ["http://localhost:4321/callback"],
  });
  const second = await oauth.registerClient({
    clientName: "Second",
    redirectUris: ["http://localhost:4321/callback"],
  });
  const otherUser = "99999999-9999-4999-8999-999999999999";
  const now = clock.now();
  for (const [userId, client] of [
    [njuSession.userId, first.client],
    [njuSession.userId, second.client],
    [otherUser, first.client],
  ] as const) {
    const familyId = `${userId}:${client.clientId}`;
    await store.createOAuthToken({
      id: familyId,
      tokenHash: `token:${familyId}`,
      kind: "access",
      clientId: client.clientId,
      userId,
      scope: ["nju-academic:read"],
      familyId,
      expiresAt: new Date(now.getTime() + 60_000),
      now,
    });
    await store.upsertOAuthClientLabel({
      userId,
      clientId: client.clientId,
      deviceLabel: familyId,
      now,
    });
    await store.createAuthorizationCode({
      codeHash: `code:${familyId}`,
      clientId: client.clientId,
      userId,
      redirectUri: "http://localhost:4321/callback",
      codeChallenge: "a".repeat(43),
      codeChallengeMethod: "S256",
      scope: ["nju-academic:read"],
      expiresAt: new Date(now.getTime() + 60_000),
      now,
    });
  }

  await oauth.revokeClient(njuSession.userId, first.client.clientId);

  assert.ok(store.tokens.get(`${njuSession.userId}:${first.client.clientId}`)?.revokedAt);
  assert.equal(store.tokens.get(`${njuSession.userId}:${second.client.clientId}`)?.revokedAt, null);
  assert.equal(store.tokens.get(`${otherUser}:${first.client.clientId}`)?.revokedAt, null);
  assert.ok(
    store.codes.get(`code:${njuSession.userId}:${first.client.clientId}`)?.consumedAt,
  );
  assert.equal(
    store.codes.get(`code:${njuSession.userId}:${second.client.clientId}`)?.consumedAt,
    null,
  );
  assert.equal(
    store.codes.get(`code:${otherUser}:${first.client.clientId}`)?.consumedAt,
    null,
  );
  assert.equal(store.labels.has(`${njuSession.userId}:${first.client.clientId}`), false);
  assert.equal(store.labels.has(`${njuSession.userId}:${second.client.clientId}`), true);
  assert.equal(store.labels.has(`${otherUser}:${first.client.clientId}`), true);
  assert.deepEqual(store.clearedCaches, [njuSession.userId]);
});
