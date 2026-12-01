import {
  AppError,
  constantTimeEqual,
  hmacToken,
  isValidScope,
  isScopeSubset,
  parseScopes,
  pkceChallenge,
  randomId,
  randomToken,
  type Clock,
  type KeyRing,
  type Logger,
  type OAuthClient,
  type OAuthClientGrantView,
  type SessionLookup,
} from "../core/api.js";
import type { Store } from "../persistence/api.js";

export interface OAuthServiceOptions {
  store: Store;
  keyRing: KeyRing;
  clock: Clock;
  logger: Logger;
  sessionLookup: SessionLookup;
  publicBaseUrl: URL;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  codeTtlSeconds: number;
  supportedScopes: string[];
}

export interface AuthorizeRequest {
  clientId: string;
  redirectUri: string;
  responseType: string;
  scope: string;
  state?: string;
  codeChallenge: string;
  codeChallengeMethod: string;
}

export interface AuthorizeResult {
  redirectUrl: string;
}

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export interface AccessTokenPrincipal {
  userId: string;
  clientId: string;
  scopes: string[];
  tokenId: string;
}

const AUTH_CODE_PREFIX = "nova_ac_";
const ACCESS_PREFIX = "nova_at_";
const REFRESH_PREFIX = "nova_rt_";
const CLIENT_PREFIX = "nova_client_";
const OAUTH_CLIENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,199}$/;
const DEVICE_LABEL_MAX_LENGTH = 80;

function truncateDeviceLabel(value: string, limit: number): string {
  return Array.from(value).slice(0, limit).join("");
}

export function isValidClientId(value: string): boolean {
  return OAUTH_CLIENT_ID_PATTERN.test(value);
}

export function normalizeDeviceLabel(
  value: string | null | undefined,
  clientName: string,
): string {
  const normalized = (value ?? "").replace(/\s+/g, " ").trim();
  if (normalized.length === 0) {
    const fallback = truncateDeviceLabel(
      clientName.replace(/\s+/g, " ").trim(),
      DEVICE_LABEL_MAX_LENGTH,
    );
    return fallback || "OAuth client";
  }
  if (Array.from(normalized).length > DEVICE_LABEL_MAX_LENGTH) {
    throw new AppError(
      "INVALID_INPUT",
      `device_label 长度必须为 1–${DEVICE_LABEL_MAX_LENGTH}。`,
    );
  }
  return normalized;
}

function isLoopback(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}

export function validateRedirectUri(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AppError("INVALID_INPUT", "redirect_uri 格式不正确。");
  }
  if (url.hash) {
    throw new AppError("INVALID_INPUT", "redirect_uri 不能包含 fragment。");
  }
  if (url.protocol === "https:") return url;
  if (url.protocol === "http:" && isLoopback(url.hostname)) return url;
  throw new AppError("INVALID_INPUT", "redirect_uri 必须使用 HTTPS 或本机 HTTP。");
}

function decodeBasic(header: string): { clientId: string; secret: string } {
  const match = /^Basic\s+(.+)$/i.exec(header);
  if (!match?.[1]) throw new AppError("INVALID_CLIENT", "客户端认证失败。");
  let decoded: string;
  try {
    decoded = Buffer.from(match[1], "base64").toString("utf8");
  } catch {
    throw new AppError("INVALID_CLIENT", "客户端认证失败。");
  }
  const index = decoded.indexOf(":");
  if (index < 0) throw new AppError("INVALID_CLIENT", "客户端认证失败。");
  return { clientId: decoded.slice(0, index), secret: decoded.slice(index + 1) };
}

export class OAuthService {
  constructor(private readonly options: OAuthServiceOptions) {}

  private get store(): Store {
    return this.options.store;
  }

  async registerClient(input: {
    clientName: string;
    redirectUris: string[];
    tokenEndpointAuthMethod?:
      | "none"
      | "client_secret_basic"
      | "client_secret_post";
    grantTypes?: string[];
  }): Promise<{
    client: OAuthClient;
    clientSecret: string | null;
    issuedAt: Date;
  }> {
    const clientName = input.clientName.trim();
    if (clientName.length === 0 || clientName.length > 200) {
      throw new AppError("INVALID_INPUT", "client_name 长度必须为 1–200。");
    }
    if (input.redirectUris.length === 0 || input.redirectUris.length > 10) {
      throw new AppError("INVALID_INPUT", "redirect_uris 数量必须为 1–10。");
    }
    const redirectUris = [...new Set(input.redirectUris.map((value) => validateRedirectUri(value).toString()))];
    const method = input.tokenEndpointAuthMethod ?? "none";
    const grantTypes = input.grantTypes ?? ["authorization_code", "refresh_token"];
    if (
      grantTypes.length === 0 ||
      grantTypes.some((value) => !["authorization_code", "refresh_token"].includes(value))
    ) {
      throw new AppError("INVALID_INPUT", "grant_types 只支持 authorization_code 和 refresh_token。");
    }
    const clientId = CLIENT_PREFIX + randomToken(18);
    const clientSecret =
      method === "none" ? null : `nova_cs_${randomToken(32)}`;
    const now = this.options.clock.now();
    const client = await this.store.createOAuthClient({
      clientId,
      clientSecretHash: clientSecret
        ? hmacToken(this.options.keyRing.tokenHmac, clientSecret)
        : null,
      clientName,
      redirectUris,
      grantTypes,
      tokenEndpointAuthMethod: method,
      now,
    });
    this.options.logger.info("oauth client registered", {
      clientId,
      tokenEndpointAuthMethod: method,
    });
    return { client, clientSecret, issuedAt: now };
  }

  async validateAuthorizeRequest(input: AuthorizeRequest): Promise<OAuthClient> {
    const client = await this.store.getOAuthClient(input.clientId);
    if (!client) throw new AppError("INVALID_CLIENT", "客户端不存在。");
    if (!client.grantTypes.includes("authorization_code")) {
      throw new AppError("INVALID_REQUEST", "客户端未注册 authorization_code。");
    }
    if (!client.redirectUris.includes(input.redirectUri)) {
      throw new AppError("INVALID_REQUEST", "redirect_uri 与注册值不匹配。");
    }
    if (input.responseType !== "code") {
      throw new AppError("INVALID_REQUEST", "仅支持 response_type=code。");
    }
    if (input.codeChallengeMethod !== "S256") {
      throw new AppError("INVALID_REQUEST", "仅支持 PKCE S256。");
    }
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(input.codeChallenge)) {
      throw new AppError("INVALID_REQUEST", "code_challenge 格式不正确。");
    }
    if (input.state !== undefined && input.state.length > 512) {
      throw new AppError("INVALID_REQUEST", "state 过长。");
    }
    try {
      for (const scope of parseScopes(input.scope)) {
        if (!isValidScope(scope)) throw new Error("invalid");
      }
    } catch {
      throw new AppError("INVALID_REQUEST", "scope 格式不正确。");
    }
    return client;
  }

  async authorize(
    input: AuthorizeRequest & { userId: string; deviceLabel?: string | null },
  ): Promise<AuthorizeResult> {
    const client = await this.validateAuthorizeRequest(input);
    let scopes: string[];
    try {
      scopes = parseScopes(input.scope);
    } catch {
      throw new AppError("INVALID_REQUEST", "授权 scope 格式不正确。");
    }
    const deviceLabel = normalizeDeviceLabel(input.deviceLabel, client.clientName);
    await this.options.sessionLookup.requireActive(input.userId);
    const now = this.options.clock.now();
    const code = AUTH_CODE_PREFIX + randomToken(32);
    await this.store.withTransaction(async (store) => {
      await store.upsertOAuthClientLabel({
        userId: input.userId,
        clientId: client.clientId,
        deviceLabel,
        now,
      });
      await store.createAuthorizationCode({
        codeHash: hmacToken(this.options.keyRing.tokenHmac, code),
        clientId: client.clientId,
        userId: input.userId,
        redirectUri: input.redirectUri,
        codeChallenge: input.codeChallenge,
        codeChallengeMethod: "S256",
        scope: scopes,
        expiresAt: new Date(now.getTime() + this.options.codeTtlSeconds * 1000),
        now,
      });
    });
    const redirect = new URL(input.redirectUri);
    redirect.searchParams.set("code", code);
    if (input.state !== undefined) redirect.searchParams.set("state", input.state);
    return { redirectUrl: redirect.toString() };
  }

  async authenticateClient(
    clientId: string,
    authorizationHeader: string | null,
    clientSecret: string | null,
  ): Promise<OAuthClient> {
    const client = await this.store.getOAuthClient(clientId);
    if (!client) throw new AppError("INVALID_CLIENT", "客户端认证失败。");
    if (client.tokenEndpointAuthMethod === "none") {
      if (authorizationHeader || clientSecret) {
        throw new AppError("INVALID_CLIENT", "公共客户端不能发送 client_secret。");
      }
      return client;
    }
    let provided = clientSecret ?? "";
    if (client.tokenEndpointAuthMethod === "client_secret_basic") {
      const basic = decodeBasic(authorizationHeader ?? "");
      if (basic.clientId !== clientId) {
        throw new AppError("INVALID_CLIENT", "客户端认证失败。");
      }
      provided = basic.secret;
    } else if (authorizationHeader) {
      throw new AppError("INVALID_CLIENT", "客户端认证方式不匹配。");
    }
    const expected = client.clientSecretHash;
    const actual = hmacToken(this.options.keyRing.tokenHmac, provided);
    if (!expected || !constantTimeEqual(expected, actual)) {
      throw new AppError("INVALID_CLIENT", "客户端认证失败。");
    }
    return client;
  }

  async exchangeCode(input: {
    clientId: string;
    clientSecret?: string | null;
    authorizationHeader?: string | null;
    code: string;
    redirectUri: string;
    codeVerifier: string;
  }): Promise<TokenResponse> {
    const client = await this.authenticateClient(
      input.clientId,
      input.authorizationHeader ?? null,
      input.clientSecret ?? null,
    );
    if (!client.grantTypes.includes("authorization_code")) {
      throw new AppError("INVALID_GRANT", "客户端未注册 authorization_code。");
    }
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(input.codeVerifier)) {
      throw new AppError("INVALID_GRANT", "code_verifier 格式不正确。");
    }
    const now = this.options.clock.now();
    const code = await this.store.consumeAuthorizationCode({
      codeHash: hmacToken(this.options.keyRing.tokenHmac, input.code),
      clientId: client.clientId,
      redirectUri: input.redirectUri,
      now,
    });
    if (!code) throw new AppError("INVALID_GRANT", "授权码无效或已使用。");
    if (
      !constantTimeEqual(code.codeChallenge, pkceChallenge(input.codeVerifier))
    ) {
      throw new AppError("INVALID_GRANT", "PKCE 校验失败。");
    }
    await this.options.sessionLookup.requireActive(code.userId);
    return this.issueTokenPair(code.userId, client.clientId, code.scope, now);
  }

  async refresh(input: {
    clientId: string;
    clientSecret?: string | null;
    authorizationHeader?: string | null;
    refreshToken: string;
    scope?: string;
  }): Promise<TokenResponse> {
    const client = await this.authenticateClient(
      input.clientId,
      input.authorizationHeader ?? null,
      input.clientSecret ?? null,
    );
    if (!client.grantTypes.includes("refresh_token")) {
      throw new AppError("INVALID_GRANT", "客户端未注册 refresh_token。");
    }
    const tokenHash = hmacToken(
      this.options.keyRing.tokenHmac,
      input.refreshToken,
    );
    const record = await this.store.getOAuthTokenByHash(tokenHash);
    if (
      !record ||
      record.kind !== "refresh" ||
      record.clientId !== client.clientId
    ) {
      throw new AppError("INVALID_GRANT", "refresh token 无效。");
    }
    if (record.revokedAt) {
      if (record.replacedBy) {
        await this.store.revokeOAuthTokenFamily(
          record.familyId,
          this.options.clock.now(),
        );
      }
      throw new AppError("INVALID_GRANT", "refresh token 已轮换或撤销。");
    }
    const now = this.options.clock.now();
    if (record.expiresAt.getTime() <= now.getTime()) {
      throw new AppError("INVALID_GRANT", "refresh token 已过期。");
    }
    await this.options.sessionLookup.requireActive(record.userId);
    let scopes: string[];
    try {
      scopes = input.scope === undefined ? record.scope : parseScopes(input.scope);
    } catch {
      throw new AppError("INVALID_GRANT", "刷新时 scope 格式不正确。");
    }
    if (!isScopeSubset(scopes, record.scope)) {
      throw new AppError("INVALID_GRANT", "刷新时不能扩大 scope。");
    }
    const accessToken = ACCESS_PREFIX + randomToken(32);
    const refreshToken = REFRESH_PREFIX + randomToken(40);
    const accessExpiresAt = new Date(
      now.getTime() + this.options.accessTokenTtlSeconds * 1000,
    );
    const refreshExpiresAt = new Date(
      now.getTime() + this.options.refreshTokenTtlSeconds * 1000,
    );
    const rotated = await this.store.rotateOAuthTokens({
      oldRefreshId: record.id,
      access: {
        id: randomId(),
        tokenHash: hmacToken(this.options.keyRing.tokenHmac, accessToken),
        clientId: client.clientId,
        userId: record.userId,
        scope: scopes,
        familyId: record.familyId,
        expiresAt: accessExpiresAt,
      },
      refresh: {
        id: randomId(),
        tokenHash: hmacToken(this.options.keyRing.tokenHmac, refreshToken),
        clientId: client.clientId,
        userId: record.userId,
        scope: scopes,
        familyId: record.familyId,
        expiresAt: refreshExpiresAt,
      },
      now,
    });
    if (!rotated) {
      throw new AppError("INVALID_GRANT", "refresh token 已使用。");
    }
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: this.options.accessTokenTtlSeconds,
      refresh_token: refreshToken,
      scope: scopes.join(" "),
    };
  }

  async validateAccessToken(rawToken: string): Promise<AccessTokenPrincipal> {
    const record = await this.store.getOAuthTokenByHash(
      hmacToken(this.options.keyRing.tokenHmac, rawToken),
    );
    const now = this.options.clock.now();
    if (
      !record ||
      record.kind !== "access" ||
      record.revokedAt ||
      record.expiresAt.getTime() <= now.getTime()
    ) {
      throw new AppError("AUTH_REQUIRED", "OAuth token 无效或已过期。");
    }
    await this.options.sessionLookup.requireActive(record.userId);
    return {
      userId: record.userId,
      clientId: record.clientId,
      scopes: record.scope,
      tokenId: record.id,
    };
  }

  async revokeUser(userId: string): Promise<void> {
    const now = this.options.clock.now();
    await this.store.withTransaction(async (store) => {
      await store.revokeOAuthTokensForUser(userId, now);
      await store.invalidateAuthorizationCodesForUser(userId, now);
      await store.deleteOAuthClientLabelsForUser(userId);
    });
  }

  async revokeClient(userId: string, clientId: string): Promise<void> {
    if (!isValidClientId(clientId)) {
      throw new AppError("INVALID_INPUT", "client_id 格式不正确。");
    }
    const now = this.options.clock.now();
    await this.store.withTransaction(async (store) => {
      await store.revokeOAuthTokensForClient(userId, clientId, now);
      await store.invalidateAuthorizationCodesForClient(userId, clientId, now);
      await store.deleteOAuthClientLabel(userId, clientId);
    });
    await this.store.deleteCacheForUser(userId);
  }

  async listClientGrantsForUser(
    userId: string,
  ): Promise<OAuthClientGrantView[]> {
    return this.store.listOAuthClientGrantsForUser(userId);
  }

  async authorizedScopes(userId: string, clientId: string): Promise<string[]> {
    return this.store.listOAuthGrantScopes(userId, clientId, this.options.clock.now());
  }

  metadata(): Record<string, unknown> {
    const issuer = this.options.publicBaseUrl.origin;
    return {
      issuer,
      authorization_endpoint: new URL("/oauth/authorize", issuer).toString(),
      token_endpoint: new URL("/oauth/token", issuer).toString(),
      registration_endpoint: new URL("/oauth/register", issuer).toString(),
      jwks_uri: new URL("/.well-known/nova-jwks.json", issuer).toString(),
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: [
        "none",
        "client_secret_basic",
        "client_secret_post",
      ],
      scopes_supported: this.options.supportedScopes,
    };
  }

  protectedResourceMetadata(): Record<string, unknown> {
    const issuer = this.options.publicBaseUrl.origin;
    return {
      resource: new URL("/mcp", issuer).toString(),
      authorization_servers: [issuer],
      bearer_methods_supported: ["header"],
      scopes_supported: this.options.supportedScopes,
    };
  }

  private async issueTokenPair(
    userId: string,
    clientId: string,
    scopes: string[],
    now: Date,
  ): Promise<TokenResponse> {
    const accessToken = ACCESS_PREFIX + randomToken(32);
    const refreshToken = REFRESH_PREFIX + randomToken(40);
    const familyId = randomId();
    const accessExpiresAt = new Date(
      now.getTime() + this.options.accessTokenTtlSeconds * 1000,
    );
    const refreshExpiresAt = new Date(
      now.getTime() + this.options.refreshTokenTtlSeconds * 1000,
    );
    await this.store.withTransaction(async (store) => {
      await store.createOAuthToken({
        id: randomId(),
        tokenHash: hmacToken(this.options.keyRing.tokenHmac, accessToken),
        kind: "access",
        clientId,
        userId,
        scope: scopes,
        familyId,
        expiresAt: accessExpiresAt,
        now,
      });
      await store.createOAuthToken({
        id: randomId(),
        tokenHash: hmacToken(this.options.keyRing.tokenHmac, refreshToken),
        kind: "refresh",
        clientId,
        userId,
        scope: scopes,
        familyId,
        expiresAt: refreshExpiresAt,
        now,
      });
    });
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: this.options.accessTokenTtlSeconds,
      refresh_token: refreshToken,
      scope: scopes.join(" "),
    };
  }
}
