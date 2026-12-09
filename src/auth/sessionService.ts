import {
  AppError,
  BROWSER_SCOPE,
  decryptSecret,
  encryptSecret,
  hmacToken,
  isValidScope,
  isScopeSubset,
  randomId,
  randomToken,
  signJwt,
  type Agent,
  type AuthContext,
  type BrowserCloseReason,
  type BrowserSessionAccess,
  type BrowserSessionAccessInput,
  type BrowserSessionControl,
  type BrowserSessionGrant,
  type Clock,
  type IdentityAssertion,
  type KeyRing,
  type Logger,
  type ManagedMcp,
  type ManagedMcpInstallation,
  type NjuSession,
  type OAuthGrantAdmin,
  type Principal,
  type SessionLookup,
  type StoredNjuSession,
  type User,
} from "../core/api.js";
import type { Store } from "../persistence/api.js";
import type { CasClient, CasLoginResult } from "./cas.js";

export interface BrowserLoginResult {
  user: User;
  session: NjuSession;
}

export interface SessionServiceOptions {
  store: Store;
  cas: CasClient;
  keyRing: KeyRing;
  clock: Clock;
  logger: Logger;
  assertionIssuer: string;
  assertionTtlSeconds: number;
  dataTokenTtlSeconds: number;
  agentSessionTtlSeconds: number;
  browserEnabled?: boolean;
  browserMcpSlug?: string;
  oauthAdmin?: OAuthGrantAdmin;
  browserSessions?: BrowserSessionControl;
}

function identitySatisfied(
  required: Record<string, string[]>,
  actual: Record<string, string[]>,
): boolean {
  for (const [key, accepted] of Object.entries(required)) {
    const values = actual[key];
    if (!values || values.length === 0) return false;
    if (!values.some((value) => accepted.includes(value))) return false;
  }
  return true;
}

export class SessionService implements SessionLookup, BrowserSessionAccess {
  constructor(private readonly options: SessionServiceOptions) {}

  private get store(): Store {
    return this.options.store;
  }

  async loginBrowser(username: string, password: string): Promise<BrowserLoginResult> {
    const result = await this.options.cas.login(username, password);
    const now = this.options.clock.now();
    const user = await this.findOrCreateUser(result, now);
    return { user, session: await this.activateSession(user, result, now) };
  }

  async beginBrowserLogin(
    returnTo: string | null,
    now = this.options.clock.now(),
  ): Promise<{ state: string; expiresAt: Date }> {
    const state = randomToken(32);
    const expiresAt = new Date(now.getTime() + 10 * 60 * 1000);
    await this.store.createLoginState({
      stateHash: hmacToken(this.options.keyRing.tokenHmac, state),
      purpose: "browser_login",
      returnTo,
      userId: null,
      agentSessionId: null,
      expiresAt,
      now,
    });
    return { state, expiresAt };
  }

  async completeBrowserLogin(state: string): Promise<string | null> {
    const consumed = await this.store.consumeLoginState({
      stateHash: hmacToken(this.options.keyRing.tokenHmac, state),
      purpose: "browser_login",
      now: this.options.clock.now(),
    });
    if (!consumed) {
      throw new AppError("AUTH_REQUIRED", "登录请求已过期，请重新登录。");
    }
    return consumed.returnTo;
  }

  private async findOrCreateUser(result: CasLoginResult, now: Date): Promise<User> {
    return this.store.findOrCreateUser({
      njuSub: result.njuSub,
      identity: result.identity,
      now,
    });
  }

  private async activateSession(
    user: User,
    result: CasLoginResult,
    now: Date,
  ): Promise<NjuSession> {
    const sessionId = randomId();
    const serialized = encryptSecret(
      this.options.keyRing.castgc,
      result.castgc,
      sessionId,
    );
    return this.store.activateNjuSession({
      sessionId,
      userId: user.id,
      castgcEnvelope: serialized,
      authTime: result.authTime,
      now,
    });
  }

  async loginAgent(
    agentSessionId: string,
    username: string,
    password: string,
  ): Promise<AuthContext> {
    const transport = await this.store.getAgentSessionById(agentSessionId);
    const checkedAt = this.options.clock.now();
    if (
      !transport ||
      transport.revokedAt ||
      transport.expiresAt.getTime() <= checkedAt.getTime()
    ) {
      throw new AppError("AUTH_REQUIRED", "Agent 会话无效或已过期。");
    }
    const result = await this.options.cas.login(username, password);
    const now = this.options.clock.now();
    const user = await this.findOrCreateUser(result, now);
    if (transport.userId && transport.userId !== user.id) {
      throw new AppError("ACCESS_DENIED", "Agent 会话已绑定到其他用户。");
    }
    const session = await this.activateSession(user, result, now);
    const agent = await this.store.findOrCreateAgent({
      userId: user.id,
      clientName: transport.clientName,
      now,
    });
    const bound = await this.store.bindAgentSession({
      id: transport.id,
      userId: user.id,
      agentId: agent.id,
      now,
      expiresAt: new Date(
        now.getTime() + this.options.agentSessionTtlSeconds * 1000,
      ),
    });
    if (!bound) {
      await this.store.expireNjuSession(session.id, now);
      throw new AppError("AUTH_REQUIRED", "Agent 会话绑定失败。");
    }
    return this.context(user, session, {
      kind: "agent",
      id: agent.id,
    }, agent, transport.id, []);
  }

  async authenticateAgentSession(rawToken: string): Promise<AuthContext> {
    const tokenHash = hmacToken(this.options.keyRing.tokenHmac, rawToken);
    const transport = await this.store.getAgentSessionByHash(tokenHash);
    const now = this.options.clock.now();
    if (
      !transport ||
      transport.revokedAt ||
      transport.expiresAt.getTime() <= now.getTime() ||
      !transport.userId ||
      !transport.agentId
    ) {
      throw new AppError("AUTH_REQUIRED", "Agent 会话无效或尚未登录。");
    }
    const user = await this.store.findUserById(transport.userId);
    const agent = await this.store.findAgentById(transport.agentId);
    if (!user || !agent || agent.userId !== user.id) {
      throw new AppError("AUTH_REQUIRED", "Agent 会话关联用户不存在。");
    }
    const session = await this.store.requireActiveNjuSession(user.id);
    await this.store.touchAgentSession(transport.id, now);
    return this.context(user, session, { kind: "agent", id: agent.id }, agent, transport.id, []);
  }

  async resolveAgentSession(rawToken: string): Promise<{
    sessionId: string;
    clientName: string;
    context: AuthContext | null;
  }> {
    const tokenHash = hmacToken(this.options.keyRing.tokenHmac, rawToken);
    const transport = await this.store.getAgentSessionByHash(tokenHash);
    const now = this.options.clock.now();
    if (
      !transport ||
      transport.revokedAt ||
      transport.expiresAt.getTime() <= now.getTime()
    ) {
      throw new AppError("AUTH_REQUIRED", "Agent 会话无效或已过期。");
    }
    if (!transport.userId || !transport.agentId) {
      return {
        sessionId: transport.id,
        clientName: transport.clientName,
        context: null,
      };
    }
    const context = await this.authenticateAgentSession(rawToken);
    return {
      sessionId: transport.id,
      clientName: transport.clientName,
      context,
    };
  }

  async oauthContext(
    userId: string,
    clientId: string,
    scopes: string[],
  ): Promise<AuthContext> {
    const user = await this.store.findUserById(userId);
    if (!user) throw new AppError("AUTH_REQUIRED", "用户不存在。");
    const session = await this.store.requireActiveNjuSession(userId);
    return this.context(
      user,
      session,
      { kind: "oauth_client", id: clientId },
      null,
      null,
      scopes,
    );
  }

  async requireActive(userId: string): Promise<NjuSession> {
    return this.store.requireActiveNjuSession(userId);
  }

  async authorize(
    input: BrowserSessionAccessInput,
  ): Promise<BrowserSessionGrant> {
    if (!input.scopes.includes(BROWSER_SCOPE)) {
      throw new AppError("SCOPE_REQUIRED", `需要 ${BROWSER_SCOPE}。`);
    }
    const installation = await this.store.getInstallationById(
      input.installationId,
    );
    if (
      !installation ||
      installation.revokedAt ||
      installation.userId !== input.userId ||
      installation.principalKind !== input.principal.kind ||
      installation.principalId !== input.principal.id ||
      installation.managedMcpId !== input.managedMcpId ||
      !isScopeSubset(input.scopes, installation.scopes)
    ) {
      throw new AppError("ACCESS_DENIED", "浏览器安装已撤销或授权已变化。");
    }
    const managedMcp = await this.store.getManagedMcpById(input.managedMcpId);
    if (
      !managedMcp ||
      managedMcp.status !== "published" ||
      !isScopeSubset(input.scopes, managedMcp.allowedScopes)
    ) {
      throw new AppError("ACCESS_DENIED", "浏览器 MCP 已停用或授权已变化。");
    }
    if (!managedMcp.allowedScopes.includes(BROWSER_SCOPE)) {
      throw new AppError("SCOPE_REQUIRED", `该 MCP 未开放 ${BROWSER_SCOPE}。`);
    }
    const session = await this.store.requireActiveNjuSession(input.userId);
    let castgc: string;
    try {
      castgc = decryptSecret(
        this.options.keyRing.castgc,
        session.castgcEnvelope,
        session.id,
      );
    } catch {
      await this.store.expireNjuSession(session.id, this.options.clock.now());
      throw new AppError("NO_ACTIVE_SESSION", "南京大学会话无法恢复。");
    }
    return {
      userId: input.userId,
      principal: input.principal,
      managedMcp,
      installation,
      session,
      scopes: input.scopes,
      castgc,
    };
  }

  async assertion(
    context: AuthContext,
    audience: string,
    requestedScopes: string[] | undefined,
    ttlSeconds?: number,
  ): Promise<IdentityAssertion> {
    const managedMcp = await this.store.getManagedMcpByAudience(audience);
    if (!managedMcp || managedMcp.status !== "published") {
      throw new AppError("INVALID_INPUT", "audience 未注册或未发布。");
    }
    const { installation, session } = await this.authorizeManagedMcp(context, managedMcp);
    const scopes = requestedScopes ?? installation.scopes;
    this.validateScopes(scopes);
    if (!isScopeSubset(scopes, installation.scopes)) {
      throw new AppError("ACCESS_DENIED", "请求的 scope 超出安装授权范围。");
    }
    if (!isScopeSubset(scopes, managedMcp.allowedScopes)) {
      throw new AppError("ACCESS_DENIED", "请求的 scope 超出该 MCP 的允许范围。");
    }

    const now = this.options.clock.now();
    const iat = Math.floor(now.getTime() / 1000);
    const requestedTtl = ttlSeconds ?? this.options.assertionTtlSeconds;
    if (!Number.isFinite(requestedTtl)) {
      throw new AppError("INVALID_INPUT", "ttlSeconds 格式不正确。");
    }
    const ttl = Math.min(
      3600,
      Math.max(60, Math.floor(requestedTtl)),
    );
    const exp = iat + ttl;
    const assertion = signJwt(
      {
        iss: this.options.assertionIssuer,
        sub: context.user.id,
        aud: managedMcp.audience,
        iat,
        exp,
        jti: randomId(),
        scope: scopes.join(" "),
        agent_id: this.principalClaim(context.principal),
        nju_sub: context.user.njuSub,
        "nju.auth_time": Math.floor(session.authTime.getTime() / 1000),
        acr: "nju-cas",
      },
      this.options.keyRing,
    );
    return {
      assertion,
      expiresAt: new Date(exp * 1000),
      audience: managedMcp.audience,
      scopes,
      keyId: this.options.keyRing.assertionKeyId,
    };
  }

  async issueDataToken(
    context: AuthContext,
    managedMcp: ManagedMcp,
  ): Promise<{ token: string; expiresAt: Date }> {
    const { installation, session } = await this.authorizeManagedMcp(context, managedMcp);
    const scopes = installation.scopes;
    this.validateScopes(scopes);
    if (!isScopeSubset(scopes, managedMcp.allowedScopes)) {
      throw new AppError("ACCESS_DENIED", "安装 scope 超出该 MCP 的允许范围。");
    }
    const now = this.options.clock.now();
    const iat = Math.floor(now.getTime() / 1000);
    const exp = iat + this.options.dataTokenTtlSeconds;
    return {
      token: signJwt(
        {
          iss: this.options.assertionIssuer,
          sub: context.user.id,
          aud: "nova-data",
          iat,
          exp,
          jti: randomId(),
          scope: scopes.join(" "),
          nju_sub: context.user.njuSub,
          principal_kind: context.principal.kind,
          principal_id: context.principal.id,
          managed_mcp_id: managedMcp.id,
          installation_id: installation.id,
          "nju.auth_time": Math.floor(session.authTime.getTime() / 1000),
        },
        this.options.keyRing,
      ),
      expiresAt: new Date(exp * 1000),
    };
  }

  async authorizeManagedMcp(
    context: AuthContext,
    managedMcp: ManagedMcp,
  ): Promise<{ installation: ManagedMcpInstallation; session: StoredNjuSession }> {
    if (managedMcp.status !== "published") {
      throw new AppError("NOT_FOUND", "MCP 不存在。");
    }
    const installation = await this.store.getInstallation(
      context.user.id,
      context.principal,
      managedMcp.id,
    );
    if (!installation || installation.revokedAt) {
      throw new AppError("ACCESS_DENIED", "尚未安装该 MCP 或安装已撤销。");
    }
    if (
      context.principal.kind === "oauth_client" &&
      !isScopeSubset(installation.scopes, context.scopes)
    ) {
      throw new AppError("ACCESS_DENIED", "OAuth token 的 scope 不覆盖该安装。");
    }
    if (!identitySatisfied(managedMcp.requiredAttributes, context.user.identity)) {
      throw new AppError("ACCESS_DENIED", "当前身份属性不满足该 MCP 的要求。");
    }
    const session = await this.store.requireActiveNjuSession(context.user.id);
    return { installation, session };
  }

  async createEmptyAgentSession(clientName: string): Promise<{ sessionId: string; token: string }> {
    const token = `nova_as_${randomToken(32)}`;
    const now = this.options.clock.now();
    const session = await this.store.createAgentSession({
      tokenHash: hmacToken(this.options.keyRing.tokenHmac, token),
      clientName,
      expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
      now,
    });
    return { sessionId: session.id, token };
  }

  async logout(userId: string): Promise<void> {
    const now = this.options.clock.now();
    await this.closeBrowser(
      () => this.options.browserSessions?.closeForUser(userId, "logout"),
    );
    await this.store.revokeNjuSessions(userId, now);
    await this.store.revokeAgentSessionsForUser(userId, now);
    const installations = await this.store.listInstallationsForUser(userId);
    for (const { installation } of installations) {
      await this.store.revokeInstallation(installation.id, now);
    }
    await this.store.deleteCacheForUser(userId);
    await this.options.oauthAdmin?.revokeUser(userId);
  }

  async revokeOAuthClientGrant(userId: string, clientId: string): Promise<void> {
    await this.closeBrowser(() =>
      this.options.browserSessions?.closeForPrincipal(
        userId,
        { kind: "oauth_client", id: clientId },
        "oauth_revoked",
      ),
    );
    await this.store.revokeManagedMcpForOAuthClient({
      userId,
      clientId,
      now: this.options.clock.now(),
    });
    await this.options.oauthAdmin?.revokeClient(userId, clientId);
  }

  async status(context: AuthContext): Promise<Record<string, unknown>> {
    return {
      authenticated: true,
      userId: context.user.id,
      njuSub: context.user.njuSub,
      authTime: context.njuSession.authTime.toISOString(),
      principalKind: context.principal.kind,
      principalId: context.principal.id,
      agentId: context.agentId,
      acr: "nju-cas",
    };
  }

  async listPublishedManagedMcps(): Promise<ManagedMcp[]> {
    return this.store.listPublishedManagedMcps();
  }

  async listAvailableManagedMcps(auth: AuthContext): Promise<ManagedMcp[]> {
    const published = await this.store.listPublishedManagedMcps();
    return published.filter((mcp) =>
      identitySatisfied(mcp.requiredAttributes, auth.user.identity),
    );
  }

  async listAvailableManagedMcpsForUser(userId: string): Promise<ManagedMcp[]> {
    const user = await this.store.findUserById(userId);
    if (!user) return [];
    const published = await this.store.listPublishedManagedMcps();
    return published.filter((mcp) =>
      identitySatisfied(mcp.requiredAttributes, user.identity),
    );
  }

  async getManagedMcpBySlug(slug: string): Promise<ManagedMcp | null> {
    return this.store.getManagedMcpBySlug(slug);
  }

  async listInstallations(userId: string) {
    return this.store.listInstallationsForUser(userId);
  }

  async listAgents(userId: string): Promise<Agent[]> {
    return this.store.listAgentsForUser(userId);
  }

  async getUser(userId: string): Promise<User | null> {
    return this.store.findUserById(userId);
  }

  async hasActiveSession(userId: string): Promise<boolean> {
    try {
      await this.store.requireActiveNjuSession(userId);
      return true;
    } catch (error) {
      if (error instanceof AppError && error.code === "NO_ACTIVE_SESSION") {
        return false;
      }
      throw error;
    }
  }

  async installManagedMcp(input: {
    userId: string;
    principal: Principal;
    slug: string;
    scopes: string[];
    riskAcknowledged?: boolean;
  }): Promise<ManagedMcpInstallation> {
    const mcp = await this.store.getManagedMcpBySlug(input.slug);
    if (!mcp || mcp.status !== "published") {
      throw new AppError("NOT_FOUND", "MCP 不存在。");
    }
    const scopes =
      input.principal.kind === "agent" ? mcp.allowedScopes : input.scopes;
    this.validateScopes(scopes);
    if (!isScopeSubset(scopes, mcp.allowedScopes)) {
      throw new AppError("ACCESS_DENIED", "安装 scope 超出该 MCP 的允许范围。");
    }
    if (scopes.includes(BROWSER_SCOPE)) {
      if (!this.options.browserEnabled) {
        throw new AppError("BROWSER_DISABLED", "浏览器能力未启用。");
      }
      if (mcp.slug !== this.options.browserMcpSlug) {
        throw new AppError("ACCESS_DENIED", "该 MCP 不是浏览器专用 MCP。");
      }
      if (input.riskAcknowledged !== true) {
        throw new AppError("ACCESS_DENIED", "浏览器 MCP 只能在门户确认风险后安装。");
      }
    }
    if (input.principal.kind === "agent") {
      const agent = await this.store.findAgentById(input.principal.id);
      if (!agent || agent.userId !== input.userId) {
        throw new AppError("ACCESS_DENIED", "Agent principal 不属于当前用户。");
      }
    } else if (!(await this.store.userHasOAuthClient(input.userId, input.principal.id))) {
      throw new AppError("ACCESS_DENIED", "OAuth 客户端未获得当前用户授权。");
    }
    const user = await this.store.findUserById(input.userId);
    if (!user || !identitySatisfied(mcp.requiredAttributes, user.identity)) {
      throw new AppError("ACCESS_DENIED", "当前身份属性不满足该 MCP 的要求。");
    }
    return this.store.upsertInstallation({
      userId: input.userId,
      principal: input.principal,
      managedMcpId: mcp.id,
      scopes,
      now: this.options.clock.now(),
    });
  }

  async uninstallManagedMcp(input: {
    userId: string;
    principal: Principal;
    slug: string;
  }): Promise<boolean> {
    const mcp = await this.store.getManagedMcpBySlug(input.slug);
    if (!mcp) throw new AppError("NOT_FOUND", "MCP 不存在。");
    const installation = await this.store.getInstallation(
      input.userId,
      input.principal,
      mcp.id,
    );
    if (!installation || installation.revokedAt) return false;
    await this.store.revokeInstallation(
      installation.id,
      this.options.clock.now(),
    );
    await this.closeBrowser(() =>
      this.options.browserSessions?.closeForInstallation(
        installation.id,
        "uninstalled",
      ),
    );
    await this.store.deleteManagedSessionsForPrincipal({
      userId: input.userId,
      principal: input.principal,
      managedMcpId: mcp.id,
      now: this.options.clock.now(),
    });
    await this.store.deleteCacheForUser(input.userId);
    return true;
  }

  async revokeAgentSession(sessionId: string): Promise<void> {
    const transport = await this.store.getAgentSessionById(sessionId);
    await this.store.revokeAgentSession(sessionId, this.options.clock.now());
    if (transport?.userId && transport.agentId) {
      await this.closeBrowser(() =>
        this.options.browserSessions?.closeForPrincipal(
          transport.userId!,
          { kind: "agent", id: transport.agentId! },
          "agent_session_ended",
        ),
      );
    }
  }

  private async closeBrowser(
    close: (() => Promise<void> | undefined) | undefined,
  ): Promise<void> {
    try {
      await close?.();
    } catch (error) {
      this.options.logger.warn("browser session cleanup failed", { error });
    }
  }

  private validateScopes(scopes: string[]): void {
    for (const scope of scopes) {
      if (!isValidScope(scope)) {
        throw new AppError("INVALID_INPUT", "scope 格式不正确。");
      }
    }
  }

  private principalClaim(principal: Principal): string {
    return principal.kind === "agent" ? principal.id : `oauth:${principal.id}`;
  }

  private context(
    user: User,
    session: NjuSession,
    principal: Principal,
    agent: Agent | null,
    agentSessionId: string | null,
    scopes: string[],
  ): AuthContext {
    return {
      user,
      njuSession: session,
      principal,
      agentId: agent?.id ?? null,
      agentSessionId,
      scopes,
    };
  }
}

export interface KeepaliveOptions {
  store: Store;
  cas: CasClient;
  keyRing: KeyRing;
  clock: Clock;
  logger: Logger;
  intervalMs: number;
  browserSessions?: BrowserSessionControl;
}

export class KeepaliveService {
  constructor(private readonly options: KeepaliveOptions) {}

  async runOnce(limit = 20): Promise<{ checked: number; expired: number }> {
    const now = this.options.clock.now();
    const leaseOwner = randomId();
    const dueBefore = new Date(now.getTime() - this.options.intervalMs);
    const sessions = await this.options.store.leaseKeepaliveSessions({
      now,
      dueBefore,
      leaseOwner,
      leaseMs: 60_000,
      limit,
    });
    let expired = 0;
    for (const session of sessions) {
      try {
        const castgc = decryptSecret(
          this.options.keyRing.castgc,
          session.castgcEnvelope,
          session.id,
        );
        await this.options.cas.check(castgc);
        await this.options.store.touchNjuSession(session.id, this.options.clock.now());
      } catch (error) {
        if (
          error instanceof AppError &&
          (error.code === "NO_ACTIVE_SESSION" || error.code === "AUTH_REQUIRED")
        ) {
          await this.options.store.expireNjuSession(
            session.id,
            this.options.clock.now(),
          );
          await this.closeBrowser(
            session.userId,
            "logout",
          );
          expired += 1;
        } else {
          this.options.logger.warn("keepalive deferred", {
            sessionId: session.id,
            userId: session.userId,
          });
          await this.options.store.releaseKeepaliveSession(session.id, leaseOwner);
        }
      }
    }
    return { checked: sessions.length, expired };
  }

  private async closeBrowser(userId: string, reason: BrowserCloseReason): Promise<void> {
    try {
      await this.options.browserSessions?.closeForUser(userId, reason);
    } catch (error) {
      this.options.logger.warn("browser session cleanup failed", { error });
    }
  }
}
