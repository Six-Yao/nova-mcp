import { BrowserError } from "./errors.js";
import {
  assertAllowedUrl,
  assertSessionId,
  isSessionId,
  normalizeOrigin,
  parseAction,
} from "./policy.js";
import type {
  BrowserActionResult,
  BrowserBackend,
  BrowserCloseReason,
  BrowserContextHandle,
  BrowserSessionLimits,
} from "./types.js";

export interface CreateSessionInput {
  sessionId: string;
  userId: string;
  castgc: string;
  authOrigin: string;
  allowedOrigins: string[];
  limits: BrowserSessionLimits;
}

interface ManagedSession {
  id: string;
  userId: string;
  handle: BrowserContextHandle;
  createdAt: number;
  expiresAt: number;
  lastActionAt: number;
  lastHeartbeatAt: number;
  actionCount: number;
  busy: boolean;
  limits: BrowserSessionLimits;
  allowedOrigins: ReadonlySet<string>;
}

export interface BrowserSessionManagerOptions {
  backend: BrowserBackend;
  maxConcurrentSessions: number;
  logger: {
    info?(message: string, fields?: Record<string, unknown>): void;
    warn(message: string, fields?: Record<string, unknown>): void;
  };
  now?: () => number;
}

function positiveInteger(
  value: unknown,
  name: string,
  max: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value <= 0 ||
    value > max
  ) {
    throw new BrowserError("INVALID_REQUEST", `${name} 格式不正确。`);
  }
  return value;
}

function parseLimits(value: unknown): BrowserSessionLimits {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new BrowserError("INVALID_REQUEST", "limits 格式不正确。");
  }
  const limits = value as Record<string, unknown>;
  return {
    maxLifetimeMs: positiveInteger(limits.maxLifetimeMs, "maxLifetimeMs", 3_600_000),
    idleTtlMs: positiveInteger(limits.idleTtlMs, "idleTtlMs", 1_800_000),
    heartbeatTimeoutMs: positiveInteger(
      limits.heartbeatTimeoutMs,
      "heartbeatTimeoutMs",
      300_000,
    ),
    maxActions: positiveInteger(limits.maxActions, "maxActions", 1000),
    maxResponseBytes: positiveInteger(
      limits.maxResponseBytes,
      "maxResponseBytes",
      16 * 1024 * 1024,
    ),
    actionTimeoutMs: positiveInteger(
      limits.actionTimeoutMs,
      "actionTimeoutMs",
      30_000,
    ),
  };
}

export class BrowserSessionManager {
  private readonly sessions = new Map<string, ManagedSession>();
  private readonly pendingUsers = new Set<string>();
  private readonly pendingSessionIds = new Set<string>();
  private readonly now: () => number;

  constructor(private readonly options: BrowserSessionManagerOptions) {
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.sessions.size;
  }

  async create(input: CreateSessionInput): Promise<{ expiresAt: Date }> {
    if (!isSessionId(input.sessionId)) {
      throw new BrowserError("INVALID_REQUEST", "sessionId 格式不正确。");
    }
    const sessionId = input.sessionId;
    if (
      typeof input.userId !== "string" ||
      input.userId.length === 0 ||
      input.userId.length > 200
    ) {
      throw new BrowserError("INVALID_REQUEST", "userId 格式不正确。");
    }
    if (
      typeof input.castgc !== "string" ||
      input.castgc.length === 0 ||
      input.castgc.length > 4096
    ) {
      throw new BrowserError("INVALID_REQUEST", "会话凭据格式不正确。");
    }
    const authOrigin = normalizeOrigin(input.authOrigin);
    if (
      !Array.isArray(input.allowedOrigins) ||
      input.allowedOrigins.length === 0 ||
      input.allowedOrigins.length > 32
    ) {
      throw new BrowserError("INVALID_REQUEST", "allowedOrigins 格式不正确。");
    }
    const allowedOrigins = new Set(
      input.allowedOrigins.map((value) => normalizeOrigin(value)),
    );
    allowedOrigins.add(authOrigin);
    const limits = parseLimits(input.limits);
    if (this.sessions.has(sessionId) || this.pendingSessionIds.has(sessionId)) {
      throw new BrowserError("RATE_LIMITED", "浏览器会话标识重复。");
    }
    if (
      this.pendingUsers.has(input.userId) ||
      [...this.sessions.values()].some((session) => session.userId === input.userId)
    ) {
      throw new BrowserError("RATE_LIMITED", "当前用户已有浏览器会话。");
    }
    this.pendingUsers.add(input.userId);
    this.pendingSessionIds.add(sessionId);
    try {
      if (
        this.sessions.size + this.pendingSessionIds.size >
        this.options.maxConcurrentSessions
      ) {
        throw new BrowserError("RATE_LIMITED", "浏览器并发会话已达上限。");
      }
      const startedAt = this.now();
      let handle: BrowserContextHandle;
      try {
        handle = await this.options.backend.create({
          sessionId,
          userId: input.userId,
          castgc: input.castgc,
          authOrigin,
          allowedOrigins: [...allowedOrigins],
          limits,
        });
      } catch (error) {
        if (error instanceof BrowserError) throw error;
        throw new BrowserError("BROWSER_UNAVAILABLE", "浏览器上下文创建失败。", {
          cause: error,
        });
      }
      const expiresAt = startedAt + limits.maxLifetimeMs;
      this.sessions.set(sessionId, {
        id: sessionId,
        userId: input.userId,
        handle,
        createdAt: startedAt,
        expiresAt,
        lastActionAt: startedAt,
        lastHeartbeatAt: startedAt,
        actionCount: 0,
        busy: false,
        limits,
        allowedOrigins,
      });
      return { expiresAt: new Date(expiresAt) };
    } finally {
      this.pendingUsers.delete(input.userId);
      this.pendingSessionIds.delete(sessionId);
    }
  }

  async action(
    sessionId: string,
    rawAction: unknown,
  ): Promise<BrowserActionResult> {
    const session = this.requireSession(sessionId);
    const now = this.now();
    this.assertLive(session, now);
    if (session.busy) {
      throw new BrowserError("RATE_LIMITED", "浏览器会话正在执行其他动作。");
    }
    session.busy = true;
    try {
      if (session.actionCount >= session.limits.maxActions) {
        await this.close(session.id, "max_actions");
        throw new BrowserError("RATE_LIMITED", "浏览器动作次数已达上限。");
      }
      if (
        rawAction &&
        typeof rawAction === "object" &&
        !Array.isArray(rawAction) &&
        (rawAction as Record<string, unknown>).action === "navigate"
      ) {
        assertAllowedUrl(
          String((rawAction as Record<string, unknown>).url),
          session.allowedOrigins,
        );
      }
      const action = parseAction(rawAction);
      session.actionCount += 1;
      let result: BrowserActionResult;
      let timedOut = false;
      let timer: NodeJS.Timeout | null = null;
      try {
        result = await Promise.race([
          session.handle.action(action),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              timedOut = true;
              reject(new BrowserError("WAIT_TIMEOUT", "浏览器操作超时。"));
            }, session.limits.actionTimeoutMs + 500);
            timer.unref();
          }),
        ]);
      } catch (error) {
        if (timedOut) {
          await this.close(session.id, "action_timeout");
        }
        if (error instanceof BrowserError) throw error;
        throw new BrowserError("BROWSER_UNAVAILABLE", "浏览器动作失败。", {
          cause: error,
        });
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (this.sessions.get(session.id) !== session) {
        throw new BrowserError("BROWSER_SESSION_EXPIRED", "浏览器会话已关闭。");
      }
      const size = Buffer.byteLength(JSON.stringify(result));
      if (size > session.limits.maxResponseBytes) {
        throw new BrowserError("RESPONSE_TOO_LARGE", "浏览器响应超过大小限制。");
      }
      session.lastActionAt = this.now();
      return result;
    } finally {
      session.busy = false;
    }
  }

  async heartbeat(sessionId: string): Promise<void> {
    const session = this.requireSession(sessionId);
    const now = this.now();
    this.assertLive(session, now);
    session.lastHeartbeatAt = now;
  }

  async close(sessionId: string, reason: BrowserCloseReason): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    this.options.logger.info?.("browser session closed", {
      sessionId,
      userId: session.userId,
      reason,
      actionCount: session.actionCount,
      durationMs: this.now() - session.createdAt,
    });
    try {
      await session.handle.close();
    } catch (error) {
      this.options.logger.warn("browser context close failed", {
        sessionId,
        reason,
      });
      void error;
    }
  }

  async reap(): Promise<void> {
    const now = this.now();
    for (const session of [...this.sessions.values()]) {
      const reason =
        now >= session.expiresAt
          ? "max_lifetime"
          : now - session.lastActionAt >= session.limits.idleTtlMs
            ? "idle_timeout"
            : now - session.lastHeartbeatAt >= session.limits.heartbeatTimeoutMs
              ? "heartbeat_lost"
              : null;
      if (reason) await this.close(session.id, reason);
    }
  }

  async shutdown(): Promise<void> {
    const ids = [...this.sessions.keys()];
    await Promise.allSettled(ids.map((id) => this.close(id, "shutdown")));
    await this.options.backend.shutdown();
  }

  private requireSession(sessionId: string): ManagedSession {
    const session = this.sessions.get(assertSessionId(sessionId));
    if (!session) {
      throw new BrowserError(
        "BROWSER_SESSION_NOT_FOUND",
        "浏览器会话不存在。",
      );
    }
    return session;
  }

  private assertLive(session: ManagedSession, now: number): void {
    if (now >= session.expiresAt) {
      void this.close(session.id, "max_lifetime");
      throw new BrowserError("BROWSER_SESSION_EXPIRED", "浏览器会话已过期。");
    }
    if (now - session.lastActionAt >= session.limits.idleTtlMs) {
      void this.close(session.id, "idle_timeout");
      throw new BrowserError("BROWSER_SESSION_EXPIRED", "浏览器会话已空闲过期。");
    }
    if (now - session.lastHeartbeatAt >= session.limits.heartbeatTimeoutMs) {
      void this.close(session.id, "heartbeat_lost");
      throw new BrowserError("BROWSER_SESSION_EXPIRED", "浏览器控制面已失联。");
    }
  }
}
