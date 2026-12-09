import {
  AppError,
  BROWSER_SCOPE,
  isScopeSubset,
  randomId,
  randomToken,
  signJwt,
  type AuditPort,
  type AuthContext,
  type BrowserCloseReason,
  type BrowserSessionAccess,
  type BrowserSessionControl,
  type BrowserTokenIssuer,
  type Clock,
  type KeyRing,
  type Logger,
  type ManagedMcp,
  type ManagedMcpInstallation,
  type Principal,
} from "../core/api.js";
import {
  sanitizeNetworkEvent,
  validateBrowserAction,
  validateSessionId,
  verifyBrowserToken,
} from "./policy.js";
import type {
  BrowserAction,
  BrowserActionResult,
  BrowserClient,
  BrowserNetworkEvent,
} from "./types.js";

export interface BrowserServiceOptions {
  enabled: boolean;
  mcpSlug: string;
  allowedOrigins: string[];
  authOrigin: string;
  keyRing: KeyRing;
  clock: Clock;
  logger: Logger;
  access: BrowserSessionAccess;
  client: BrowserClient;
  audit: AuditPort;
  assertionIssuer: string;
  tokenTtlSeconds: number;
  sessionTtlSeconds: number;
  idleTtlSeconds: number;
  heartbeatSeconds: number;
  reaperIntervalMs: number;
  maxActions: number;
  maxResponseBytes: number;
  maxConcurrentSessions: number;
}

interface LocalSession {
  id: string;
  userId: string;
  principal: Principal;
  managedMcpId: string;
  installationId: string;
  scopes: string[];
  expiresAt: Date;
  lastActionAt: Date;
  maxLifetimeAt: Date;
  actionCount: number;
  busy: boolean;
}

export class BrowserService implements BrowserTokenIssuer, BrowserSessionControl {
  private readonly sessions = new Map<string, LocalSession>();
  private reaper: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(private readonly options: BrowserServiceOptions) {}

  start(): void {
    if (!this.options.enabled) return;
    if (!this.reaper) {
      this.reaper = setInterval(() => {
        void this.reap(Date.now());
      }, this.options.reaperIntervalMs);
      this.reaper.unref();
    }
    if (!this.heartbeatTimer) {
      this.heartbeatTimer = setInterval(() => {
        void this.heartbeatAll();
      }, this.options.heartbeatSeconds * 1000);
      this.heartbeatTimer.unref();
    }
  }

  async stop(): Promise<void> {
    if (this.reaper) clearInterval(this.reaper);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.reaper = null;
    this.heartbeatTimer = null;
    await this.closeAll("shutdown");
  }

  async issue(
    context: AuthContext,
    managedMcp: ManagedMcp,
    installation: ManagedMcpInstallation,
  ): Promise<{ token: string; expiresAt: Date } | null> {
    if (!this.options.enabled || managedMcp.slug !== this.options.mcpSlug) {
      return null;
    }
    if (managedMcp.status !== "published") {
      return null;
    }
    if (!managedMcp.allowedScopes.includes(BROWSER_SCOPE)) {
      return null;
    }
    if (
      installation.revokedAt ||
      installation.userId !== context.user.id ||
      installation.principalKind !== context.principal.kind ||
      installation.principalId !== context.principal.id ||
      installation.managedMcpId !== managedMcp.id ||
      !installation.scopes.includes(BROWSER_SCOPE) ||
      !isScopeSubset(installation.scopes, managedMcp.allowedScopes)
    ) {
      return null;
    }
    if (
      context.principal.kind === "oauth_client" &&
      !context.scopes.includes(BROWSER_SCOPE)
    ) {
      return null;
    }
    const now = this.options.clock.now();
    const iat = Math.floor(now.getTime() / 1000);
    const exp = iat + this.options.tokenTtlSeconds;
    return {
      token: signJwt(
        {
          iss: this.options.assertionIssuer,
          sub: context.user.id,
          aud: "nova-browser",
          iat,
          exp,
          jti: randomId(),
          scope: BROWSER_SCOPE,
          principal_kind: context.principal.kind,
          principal_id: context.principal.id,
          managed_mcp_id: managedMcp.id,
          installation_id: installation.id,
        },
        this.options.keyRing,
      ),
      expiresAt: new Date(exp * 1000),
    };
  }

  async create(
    token: string,
    input: { mode: "nju" },
  ): Promise<{
    sessionId: string;
    expiresAt: Date;
    allowedOrigins: string[];
  }> {
    this.requireEnabled();
    if (input.mode !== "nju") {
      throw new AppError("INVALID_ACTION", "浏览器模式不受支持。");
    }
    const claims = this.verifyToken(token);
    const grant = await this.authorize(claims);
    const userId = claims.userId;
    const existing = [...this.sessions.values()].find(
      (session) => session.userId === userId,
    );
    if (existing) {
      if (
        existing.principal.kind !== claims.principal.kind ||
        existing.principal.id !== claims.principal.id ||
        existing.installationId !== claims.installationId
      ) {
        throw new AppError("RATE_LIMITED", "当前用户已有其他浏览器会话。");
      }
      await this.close(existing.id, "client_closed");
    }
    if (this.sessions.size >= this.options.maxConcurrentSessions) {
      throw new AppError("RATE_LIMITED", "浏览器并发会话已达上限。");
    }
    const sessionId = `nbs_${randomToken(24)}`;
    const now = this.options.clock.now();
    const result = await this.options.client.create({
      sessionId,
      userId,
      castgc: grant.castgc,
      authOrigin: this.options.authOrigin,
      allowedOrigins: this.options.allowedOrigins,
      limits: {
        maxLifetimeMs: this.options.sessionTtlSeconds * 1000,
        idleTtlMs: this.options.idleTtlSeconds * 1000,
        heartbeatTimeoutMs: 90_000,
        maxActions: this.options.maxActions,
        maxResponseBytes: this.options.maxResponseBytes,
        actionTimeoutMs: 30_000,
      },
    });
    const local: LocalSession = {
      id: sessionId,
      userId,
      principal: claims.principal,
      managedMcpId: claims.managedMcpId,
      installationId: claims.installationId,
      scopes: [BROWSER_SCOPE],
      expiresAt: result.expiresAt,
      lastActionAt: now,
      maxLifetimeAt: new Date(
        now.getTime() + this.options.sessionTtlSeconds * 1000,
      ),
      actionCount: 0,
      busy: false,
    };
    this.sessions.set(sessionId, local);
    await this.audit(local, "browser_session_create", {
      status: "ok",
      startedAt: Date.now(),
      details: {
        allowedOrigins: this.options.allowedOrigins,
        sessionExpiresAt: result.expiresAt.toISOString(),
      },
    });
    return {
      sessionId,
      expiresAt: result.expiresAt,
      allowedOrigins: [...this.options.allowedOrigins],
    };
  }

  async action(
    token: string,
    sessionId: string,
    rawAction: unknown,
    requestId: string,
  ): Promise<BrowserActionResult> {
    this.requireEnabled();
    const startedAt = Date.now();
    const claims = this.verifyToken(token);
    const action = validateBrowserAction(rawAction);
    const local = this.requireOwnedSession(sessionId, claims);
    if (local.busy) {
      throw new AppError("RATE_LIMITED", "浏览器会话正在执行其他动作。");
    }
    local.busy = true;
    try {
      if (local.actionCount >= this.options.maxActions) {
        await this.close(local.id, "max_actions");
        throw new AppError("RATE_LIMITED", "浏览器动作次数已达上限。");
      }
      await this.authorize(claims);
      local.actionCount += 1;
      const result = await this.options.client.action(local.id, action);
      if (this.sessions.get(local.id) !== local) {
        throw new AppError("BROWSER_SESSION_EXPIRED", "浏览器会话已关闭。");
      }
      const size = this.responseSize(result);
      if (size > this.options.maxResponseBytes) {
        throw new AppError("RESPONSE_TOO_LARGE", "浏览器响应超过大小限制。");
      }
      local.lastActionAt = this.options.clock.now();
      await this.audit(local, "browser_action", {
        status: "ok",
        startedAt,
        size,
        details: this.actionDetails(action, result, requestId),
      });
      return result;
    } catch (error) {
      await this.audit(local, "browser_action", {
        status: "error",
        startedAt,
        errorCode: error instanceof AppError ? error.code : "INTERNAL",
        details: this.actionDetails(action, null, requestId),
      });
      throw error;
    } finally {
      local.busy = false;
    }
  }

  async delete(token: string, sessionId: string): Promise<void> {
    this.requireEnabled();
    const claims = this.verifyToken(token);
    const local = this.requireOwnedSession(sessionId, claims);
    await this.close(local.id, "client_closed");
  }

  async closeForUser(
    userId: string,
    reason: BrowserCloseReason,
  ): Promise<void> {
    await this.closeMatching(
      (session) => session.userId === userId,
      reason,
    );
  }

  async closeForPrincipal(
    userId: string,
    principal: Principal,
    reason: BrowserCloseReason,
  ): Promise<void> {
    await this.closeMatching(
      (session) =>
        session.userId === userId &&
        session.principal.kind === principal.kind &&
        session.principal.id === principal.id,
      reason,
    );
  }

  async closeForInstallation(
    installationId: string,
    reason: BrowserCloseReason,
  ): Promise<void> {
    await this.closeMatching(
      (session) => session.installationId === installationId,
      reason,
    );
  }

  private verifyToken(token: string): ReturnType<typeof verifyBrowserToken> {
    return verifyBrowserToken(
      token,
      this.options.keyRing,
      this.options.assertionIssuer,
      this.options.clock,
    );
  }

  private async authorize(
    claims: ReturnType<typeof verifyBrowserToken>,
  ): Promise<Awaited<ReturnType<BrowserSessionAccess["authorize"]>>> {
    const grant = await this.options.access.authorize({
      userId: claims.userId,
      principal: claims.principal,
      managedMcpId: claims.managedMcpId,
      installationId: claims.installationId,
      scopes: [BROWSER_SCOPE],
    });
    if (grant.managedMcp.slug !== this.options.mcpSlug) {
      throw new AppError("ACCESS_DENIED", "该 MCP 不能使用浏览器能力。");
    }
    return grant;
  }

  private requireOwnedSession(
    sessionId: string,
    claims: ReturnType<typeof verifyBrowserToken>,
  ): LocalSession {
    const local = this.sessions.get(validateSessionId(sessionId));
    if (
      !local ||
      local.userId !== claims.userId ||
      local.principal.kind !== claims.principal.kind ||
      local.principal.id !== claims.principal.id ||
      local.managedMcpId !== claims.managedMcpId ||
      local.installationId !== claims.installationId
    ) {
      throw new AppError("BROWSER_SESSION_NOT_FOUND", "浏览器会话不存在。");
    }
    const now = this.options.clock.now();
    if (local.expiresAt.getTime() <= now.getTime()) {
      void this.close(local.id, "max_lifetime");
      throw new AppError("BROWSER_SESSION_EXPIRED", "浏览器会话已过期。");
    }
    return local;
  }

  private async closeMatching(
    predicate: (session: LocalSession) => boolean,
    reason: BrowserCloseReason,
  ): Promise<void> {
    const ids = [...this.sessions.values()]
      .filter(predicate)
      .map((session) => session.id);
    await Promise.allSettled(ids.map((id) => this.close(id, reason)));
  }

  private async close(id: string, reason: string): Promise<void> {
    const local = this.sessions.get(id);
    if (!local) return;
    this.sessions.delete(id);
    try {
      await this.options.client.close(id, reason);
    } catch (error) {
      this.options.logger.warn("browser session close failed", {
        sessionId: id,
        reason,
      });
      void error;
    }
    await this.audit(local, "browser_session_close", {
      status: "ok",
      startedAt: Date.now(),
      details: { reason },
    });
  }

  private async closeAll(reason: BrowserCloseReason): Promise<void> {
    const ids = [...this.sessions.keys()];
    await Promise.allSettled(ids.map((id) => this.close(id, reason)));
  }

  private async heartbeatAll(): Promise<void> {
    const now = this.options.clock.now();
    for (const local of [...this.sessions.values()]) {
      if (now.getTime() >= local.expiresAt.getTime()) {
        await this.close(local.id, "max_lifetime");
        continue;
      }
      try {
        await this.options.client.heartbeat(local.id);
      } catch {
        await this.close(local.id, "process_crash");
      }
    }
  }

  private async reap(nowMs: number): Promise<void> {
    for (const local of [...this.sessions.values()]) {
      const reason =
        nowMs >= local.expiresAt.getTime()
          ? "max_lifetime"
          : nowMs >= local.maxLifetimeAt.getTime()
            ? "max_lifetime"
            : nowMs - local.lastActionAt.getTime() >=
                this.options.idleTtlSeconds * 1000
              ? "idle_timeout"
              : null;
      if (reason) await this.close(local.id, reason);
    }
  }

  private responseSize(result: BrowserActionResult): number {
    return Buffer.byteLength(JSON.stringify(result));
  }

  private actionDetails(
    action: BrowserAction,
    result: BrowserActionResult | null,
    requestId: string,
  ): Record<string, unknown> {
    const network = (result?.network ?? [])
      .map(sanitizeNetworkEvent)
      .filter((event): event is BrowserNetworkEvent => event !== null)
      .slice(0, 100);
    return {
      requestId,
      action: action.action,
      ...(action.action === "navigate"
        ? { url: this.safeUrlDetail(action.url) }
        : {}),
      ...(result?.url ? { finalUrl: this.safeUrlDetail(result.url) } : {}),
      ...(result?.elements ? { elementCount: result.elements.length } : {}),
      ...(network.length > 0 ? { network } : {}),
    };
  }

  private safeUrlDetail(value: string): string {
    try {
      const url = new URL(value);
      return `${url.origin}${url.pathname}`;
    } catch {
      return "[invalid]";
    }
  }

  private async audit(
    local: LocalSession,
    event: string,
    input: {
      status: "ok" | "error";
      startedAt: number;
      size?: number;
      errorCode?: string;
      details: Record<string, unknown>;
    },
  ): Promise<void> {
    try {
      await this.options.audit.recordAudit({
        userId: local.userId,
        principal: local.principal,
        event,
        managedMcpId: local.managedMcpId,
        namespace: "browser",
        resource: event === "browser_action" ? String(input.details.action) : null,
        status: input.status,
        durationMs: Date.now() - input.startedAt,
        sizeBytes: input.size ?? null,
        errorCode: input.errorCode ?? null,
        details: input.details,
        createdAt: this.options.clock.now(),
      });
    } catch (error) {
      this.options.logger.warn("browser audit write failed", { event });
      void error;
    }
  }

  private requireEnabled(): void {
    if (!this.options.enabled) {
      throw new AppError("BROWSER_DISABLED", "浏览器能力未启用。");
    }
  }

}
