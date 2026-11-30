import assert from "node:assert/strict";
import test from "node:test";
import {
  AppError,
  createKeyRing,
  createSilentLogger,
  pkceChallenge,
  type OAuthAuthorizationCode,
  type OAuthClient,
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
  async listOAuthClientsForUser() {
    return [...this.clients.values()];
  }
  async userHasOAuthClient() {
    return true;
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
