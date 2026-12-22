import {
  AppError,
  BROWSER_LOGIN_HANDOFF_TOOL,
  parseBrowserLoginMarker,
  type AuthContext,
  type BrowserLoginMarker,
  type BrowserLoginOutcome,
  type Logger,
  type ManagedMcp,
  type Principal,
} from "../core/api.js";
import type { SessionService } from "../auth/api.js";
import {
  HttpManagedMcpToolInvoker,
  type ManagedMcpToolInvoker,
} from "./invoker.js";

export interface BrowserLoginProviderResult {
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface BrowserLoginServiceOptions {
  sessions: SessionService;
  logger: Logger;
  handoffTimeoutMs: number;
  createInvoker?: (auth: AuthContext) => ManagedMcpToolInvoker;
}

function handoffKey(
  userId: string,
  principal: Principal,
  managedMcpId: string,
  marker: BrowserLoginMarker,
): string {
  return JSON.stringify([
    userId,
    principal.kind,
    principal.id,
    managedMcpId,
    marker.sessionId,
    marker.serviceUrl,
  ]);
}

function safeReason(value: string): string {
  return value
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/\bST-[A-Za-z0-9._-]+/g, "[redacted]")
    .replace(/\bticket\s*[:=]\s*[^\s&]+/gi, "ticket=[redacted]")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, 200);
}

function handoffOutcome(result: BrowserLoginProviderResult): BrowserLoginOutcome {
  if (result.isError) {
    throw new AppError(
      "UPSTREAM_UNAVAILABLE",
      "浏览器提供者未能完成登录交接。",
    );
  }
  const content = result.structuredContent;
  if (!content || typeof content !== "object" || Array.isArray(content)) {
    throw new AppError(
      "UPSTREAM_UNAVAILABLE",
      "浏览器提供者返回了无效的握手结果。",
    );
  }
  if (content.status === "completed") {
    return { status: "completed" };
  }
  if (
    content.status === "requires_human" &&
    typeof content.reason === "string"
  ) {
    const reason = safeReason(content.reason);
    if (reason) {
      return { status: "requires_human", reason };
    }
  }
  throw new AppError(
    "UPSTREAM_UNAVAILABLE",
    "浏览器提供者返回了无效的握手结果。",
  );
}

export class BrowserLoginService {
  private readonly inFlight = new Map<
    string,
    Promise<BrowserLoginOutcome>
  >();

  constructor(private readonly options: BrowserLoginServiceOptions) {}

  async handleProviderResult(
    auth: AuthContext,
    slug: string,
    result: BrowserLoginProviderResult,
  ): Promise<BrowserLoginOutcome | null> {
    if (
      !result.structuredContent ||
      !Object.prototype.hasOwnProperty.call(
        result.structuredContent,
        "novaBrowserLogin",
      )
    ) {
      return null;
    }
    if (result.isError) {
      throw new AppError("INVALID_INPUT", "浏览器登录请求标记无效。");
    }
    const marker = parseBrowserLoginMarker(
      result.structuredContent.novaBrowserLogin,
    );
    const mcp = await this.options.sessions.getManagedMcpBySlug(slug);
    if (!mcp || mcp.status !== "published") {
      throw new AppError("NOT_FOUND", "MCP 不存在。");
    }
    const { installation } =
      await this.options.sessions.authorizeBrowserLogin(auth, mcp);
    const key = handoffKey(
      auth.user.id,
      auth.principal,
      mcp.id,
      marker,
    );
    const active = this.inFlight.get(key);
    if (active) return active;

    const pending = this.execute(
      auth.user.id,
      auth.principal,
      mcp,
      installation.scopes,
      marker,
    );
    this.inFlight.set(key, pending);
    const clear = () => {
      if (this.inFlight.get(key) === pending) {
        this.inFlight.delete(key);
      }
    };
    void pending.then(clear, clear);
    return pending;
  }

  private async execute(
    userId: string,
    principal: Principal,
    mcp: ManagedMcp,
    scopes: string[],
    marker: BrowserLoginMarker,
  ): Promise<BrowserLoginOutcome> {
    try {
      const fresh = await this.options.sessions.freshContextForPrincipal({
        userId,
        principal,
        scopes,
      });
      const ticket = await this.options.sessions.issueBrowserServiceTicket(
        fresh,
        mcp,
        marker.serviceUrl,
      );
      const handoff = {
        sessionId: marker.sessionId,
        serviceUrl: marker.serviceUrl,
        loginUrl: ticket.loginUrl,
      };
      ticket.loginUrl = "";
      try {
        const invoker =
          this.options.createInvoker?.(fresh) ??
          new HttpManagedMcpToolInvoker({
            sessions: this.options.sessions,
            auth: fresh,
            logger: this.options.logger,
            timeoutMs: this.options.handoffTimeoutMs,
          });
        const result = await invoker.callTool(
          mcp.slug,
          BROWSER_LOGIN_HANDOFF_TOOL,
          handoff,
        );
        const outcome = handoffOutcome(result);
        this.options.logger.info("browser login handoff finished", {
          slug: mcp.slug,
          status: outcome.status,
        });
        return outcome;
      } finally {
        handoff.loginUrl = "";
      }
    } catch (error) {
      const appError =
        error instanceof AppError
          ? error
          : new AppError("INTERNAL", "浏览器登录握手失败。", {
              expose: false,
              cause: error,
            });
      this.options.logger.warn("browser login handoff failed", {
        slug: mcp.slug,
        errorCode: appError.code,
      });
      throw appError;
    }
  }
}
