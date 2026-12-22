import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  AppError,
  BROWSER_LOGIN_HANDOFF_TOOL,
  decryptSecret,
  encryptSecret,
  hmacToken,
  randomToken,
  readBody,
  sendError,
  type AuthContext,
  type Clock,
  type KeyRing,
  type Logger,
  type ManagedMcpProxyStore,
} from "../core/api.js";
import type { SessionService } from "../auth/api.js";

const FORWARD_REQUEST_HEADERS = [
  "accept",
  "content-type",
  "mcp-protocol-version",
  "last-event-id",
];
const FORWARD_RESPONSE_HEADERS = [
  "content-type",
  "cache-control",
  "mcp-protocol-version",
];
const MAX_PROXY_BODY = 10 * 1024 * 1024;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export interface ManagedProxyOptions {
  store: ManagedMcpProxyStore;
  sessions: SessionService;
  keyRing: KeyRing;
  clock: Clock;
  logger: Logger;
  fetch?: typeof fetch;
}

export interface ProxyRequest {
  slug: string;
  auth: AuthContext;
  clientSessionToken: string | null;
  requestId: string;
}

export class ManagedMcpProxy {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: ManagedProxyOptions) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  async handle(
    request: IncomingMessage,
    response: ServerResponse,
    context: ProxyRequest,
  ): Promise<void> {
    const mcp = await this.options.store.getManagedMcpBySlug(context.slug);
    if (!mcp || mcp.status !== "published") {
      throw new AppError("NOT_FOUND", "MCP 不存在。");
    }
    const { installation } = await this.options.sessions.authorizeManagedMcp(
      context.auth,
      mcp,
    );
    const assertion = await this.options.sessions.assertion(
      context.auth,
      mcp.audience,
      installation.scopes,
    );
    const dataToken = await this.options.sessions.issueDataToken(context.auth, mcp);
    const fileToken = await this.options.sessions.issueFileToken(
      context.auth,
      mcp,
    );

    const sessionHash = context.clientSessionToken
      ? hmacToken(this.options.keyRing.tokenHmac, context.clientSessionToken)
      : null;
    if (
      context.auth.principal.kind === "oauth_client" &&
      context.clientSessionToken &&
      !context.clientSessionToken.startsWith("nova_mps_")
    ) {
      throw new AppError("NOT_FOUND", "MCP 会话不存在。");
    }
    const existingSession = sessionHash
      ? await this.options.store.getManagedSessionByHash(sessionHash)
      : null;
    if (
      existingSession &&
      (existingSession.revokedAt ||
        existingSession.expiresAt.getTime() <= this.options.clock.now().getTime() ||
        existingSession.userId !== context.auth.user.id ||
        existingSession.managedMcpId !== mcp.id ||
        existingSession.principalKind !== context.auth.principal.kind ||
        existingSession.principalId !== context.auth.principal.id ||
        existingSession.installationId !== installation.id)
    ) {
      throw new AppError("NOT_FOUND", "MCP 会话不存在。");
    }
    const upstreamSessionId = existingSession
      ? decryptSecret(
          this.options.keyRing.sessionEnvelope,
          existingSession.upstreamSessionEnvelope,
          existingSession.sessionHash,
        )
      : null;

    const upstreamUrl = new URL(mcp.upstreamUrl);
    const incomingUrl = new URL(request.url ?? "/", "http://placeholder");
    incomingUrl.searchParams.delete("session");
    for (const [key, value] of incomingUrl.searchParams) {
      upstreamUrl.searchParams.set(key, value);
    }

    const headers = new Headers();
    for (const name of FORWARD_REQUEST_HEADERS) {
      const value = request.headers[name];
      if (typeof value === "string") headers.set(name, value);
    }
    headers.set("authorization", `Bearer ${assertion.assertion}`);
    headers.set("x-nova-mcp-slug", mcp.slug);
    headers.set("x-nova-data-token", dataToken.token);
    if (fileToken) headers.set("x-nova-file-token", fileToken.token);
    if (upstreamSessionId) headers.set("mcp-session-id", upstreamSessionId);

    const method = request.method ?? "GET";
    const body =
      method === "GET" || method === "HEAD"
        ? undefined
        : await readBody(request, MAX_PROXY_BODY);
    if (body) assertNoDirectBrowserHandoff(body);
    const abort = new AbortController();
    response.on("close", () => {
      if (!response.writableEnded) abort.abort();
    });

    let upstream: Response;
    try {
      upstream = await this.fetchImpl(upstreamUrl, {
        method,
        headers,
        body,
        redirect: "manual",
        signal: abort.signal,
      });
    } catch (error) {
      if (abort.signal.aborted) return;
      this.options.logger.warn("managed MCP upstream unavailable", {
        slug: mcp.slug,
        requestId: context.requestId,
      });
      throw new AppError("UPSTREAM_UNAVAILABLE", "上游 MCP 不可用。", { cause: error });
    }

    if (upstream.status >= 300 && upstream.status < 400) {
      await upstream.body?.cancel();
      throw new AppError("UPSTREAM_UNAVAILABLE", "上游 MCP 返回了重定向。");
    }

    const upstreamMcpSession = upstream.headers.get("mcp-session-id");
    let clientSessionToken = context.clientSessionToken;
    if (upstreamMcpSession) {
      if (!clientSessionToken) clientSessionToken = `nova_mps_${randomToken(32)}`;
      if (clientSessionToken) {
        const newHash = hmacToken(this.options.keyRing.tokenHmac, clientSessionToken);
        const now = this.options.clock.now();
        await this.options.store.putManagedSession({
          sessionHash: newHash,
          managedMcpId: mcp.id,
          installationId: installation.id,
          userId: context.auth.user.id,
          principal: context.auth.principal,
          upstreamSessionEnvelope: encryptSecret(
            this.options.keyRing.sessionEnvelope,
            upstreamMcpSession,
            newHash,
          ),
          expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
          now,
        });
      }
    }

    const headersOut: Record<string, string> = {};
    for (const name of FORWARD_RESPONSE_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) headersOut[name] = value;
    }
    if (clientSessionToken) headersOut["mcp-session-id"] = clientSessionToken;
    response.writeHead(upstream.status, headersOut);

    if (!upstream.body) {
      response.end();
      return;
    }
    const stream = Readable.fromWeb(
      upstream.body as unknown as import("node:stream/web").ReadableStream,
    );
    stream.on("error", () => {
      if (!response.headersSent) {
        sendError(response, new AppError("UPSTREAM_UNAVAILABLE", "上游响应中断。"), context.requestId);
      } else {
        response.destroy();
      }
    });
    stream.pipe(response);
  }
}

function assertNoDirectBrowserHandoff(body: Buffer): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    return;
  }
  const messages = Array.isArray(parsed) ? parsed : [parsed];
  for (const raw of messages) {
    if (!raw || typeof raw !== "object") continue;
    const message = raw as { method?: unknown; params?: unknown };
    if (
      message.method !== "tools/call" ||
      !message.params ||
      typeof message.params !== "object"
    ) {
      continue;
    }
    if (
      (message.params as { name?: unknown }).name === BROWSER_LOGIN_HANDOFF_TOOL
    ) {
      throw new AppError(
        "ACCESS_DENIED",
        "浏览器登录握手只能由 Nova 在受管 MCP 返回登录标记后调用。",
      );
    }
  }
}
