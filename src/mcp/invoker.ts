import { randomUUID } from "node:crypto";
import {
  AppError,
  NOVA_VERSION,
  type AuthContext,
  type Logger,
  type ManagedMcp,
} from "../core/api.js";
import type { SessionService } from "../auth/api.js";
import type { BrowserTokenIssuer } from "../core/api.js";
import type { McpToolResult } from "./tools.js";

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 20_000;
const CLOSE_TIMEOUT_MS = 2_000;
const PROTOCOL_VERSION = "2025-06-18";
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface ManagedMcpToolInvoker {
  listTools(slug: string): Promise<unknown[]>;
  callTool(
    slug: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<McpToolResult>;
}

export interface ManagedMcpToolInvokerOptions {
  sessions: SessionService;
  auth: AuthContext;
  logger: Logger;
  browserTokens?: BrowserTokenIssuer;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

interface UpstreamSession {
  mcp: ManagedMcp;
  url: URL;
  assertion: string;
  dataToken: string;
  browserToken: string | null;
  sessionId: string | null;
}

interface JsonRpcMessage {
  result?: unknown;
  error?: unknown;
}

export class HttpManagedMcpToolInvoker implements ManagedMcpToolInvoker {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: ManagedMcpToolInvokerOptions) {
    this.fetchImpl = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async listTools(slug: string): Promise<unknown[]> {
    const mcp = await this.load(slug);
    const session = await this.open(mcp);
    try {
      const result = await this.post(session, "tools/list", {});
      const tools = (result as { tools?: unknown }).tools;
      if (!Array.isArray(tools)) {
        throw new AppError("UPSTREAM_UNAVAILABLE", "子 MCP 返回了无效的工具列表。");
      }
      return tools;
    } finally {
      this.close(session);
    }
  }

  async callTool(
    slug: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<McpToolResult> {
    const mcp = await this.load(slug);
    const session = await this.open(mcp);
    try {
      const result = await this.post(session, "tools/call", {
        name: tool,
        arguments: args,
      });
      return asToolResult(result);
    } finally {
      this.close(session);
    }
  }

  private async load(slug: string): Promise<ManagedMcp> {
    if (!SLUG_PATTERN.test(slug)) {
      throw new AppError("INVALID_INPUT", "slug 格式不正确。");
    }
    const mcp = await this.options.sessions.getManagedMcpBySlug(slug);
    if (!mcp || mcp.status !== "published") {
      throw new AppError("NOT_FOUND", "MCP 不存在。");
    }
    return mcp;
  }

  private async open(mcp: ManagedMcp): Promise<UpstreamSession> {
    const { installation } = await this.options.sessions.authorizeManagedMcp(
      this.options.auth,
      mcp,
    );
    const assertion = await this.options.sessions.assertion(
      this.options.auth,
      mcp.audience,
      installation.scopes,
    );
    const dataToken = await this.options.sessions.issueDataToken(
      this.options.auth,
      mcp,
    );
    const browserToken = await this.options.browserTokens?.issue(
      this.options.auth,
      mcp,
      installation,
    );
    const session: UpstreamSession = {
      mcp,
      url: new URL(mcp.upstreamUrl),
      assertion: assertion.assertion,
      dataToken: dataToken.token,
      browserToken: browserToken?.token ?? null,
      sessionId: null,
    };
    try {
      const initialized = await this.request(session, {
        jsonrpc: "2.0",
        id: randomUUID(),
        method: "initialize",
        params: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "nova-mcp", version: NOVA_VERSION },
        },
      });
      session.sessionId = initialized.response.headers.get("mcp-session-id");
      await this.notify(session, "notifications/initialized");
      return session;
    } catch (error) {
      this.close(session);
      throw error;
    }
  }

  private async notify(
    session: UpstreamSession,
    method: string,
  ): Promise<void> {
    const response = await this.send(session, {
      jsonrpc: "2.0",
      method,
    });
    await response.body?.cancel();
  }

  private async post(
    session: UpstreamSession,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const message = await this.request(session, {
      jsonrpc: "2.0",
      id: randomUUID(),
      method,
      params,
    });
    return message.message.result;
  }

  private async request(
    session: UpstreamSession,
    body: Record<string, unknown>,
  ): Promise<{ message: JsonRpcMessage; response: Response }> {
    const response = await this.send(session, body);
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) {
      throw new AppError("UPSTREAM_UNAVAILABLE", "子 MCP 响应过大。");
    }
    let message: JsonRpcMessage;
    try {
      message = parseJsonRpc(text, response.headers.get("content-type"), body.id);
    } catch {
      throw new AppError("UPSTREAM_UNAVAILABLE", "子 MCP 返回了无效响应。");
    }
    if (message.error !== undefined) {
      this.options.logger.warn("managed MCP returned error", {
        slug: session.mcp.slug,
        method: body.method,
      });
      throw new AppError("UPSTREAM_UNAVAILABLE", "子 MCP 调用失败。");
    }
    return { message, response };
  }

  private async send(
    session: UpstreamSession,
    body: Record<string, unknown>,
  ): Promise<Response> {
    const headers = this.headers(session);
    let response: Response;
    try {
      response = await this.fetchImpl(session.url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      this.options.logger.warn("managed MCP call failed", {
        slug: session.mcp.slug,
        method: body.method,
      });
      throw new AppError("UPSTREAM_UNAVAILABLE", "子 MCP 不可用。", {
        cause: error,
      });
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new AppError("UPSTREAM_UNAVAILABLE", "子 MCP 返回了重定向。");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw httpError(response.status);
    }
    return response;
  }

  private headers(session: UpstreamSession): Headers {
    const headers = new Headers({
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": PROTOCOL_VERSION,
      authorization: `Bearer ${session.assertion}`,
      "x-nova-mcp-slug": session.mcp.slug,
      "x-nova-data-token": session.dataToken,
    });
    if (session.sessionId) headers.set("mcp-session-id", session.sessionId);
    if (session.browserToken) {
      headers.set("x-nova-browser-token", session.browserToken);
    }
    return headers;
  }

  private close(session: UpstreamSession): void {
    if (!session.sessionId) return;
    void this.fetchImpl(session.url, {
      method: "DELETE",
      headers: this.headers(session),
      redirect: "manual",
      signal: AbortSignal.timeout(CLOSE_TIMEOUT_MS),
    }).catch(() => undefined);
  }
}

function httpError(status: number): AppError {
  if (status === 401) return new AppError("AUTH_REQUIRED", "子 MCP 身份无效。");
  if (status === 403) return new AppError("ACCESS_DENIED", "子 MCP 拒绝访问。");
  if (status === 404) return new AppError("NOT_FOUND", "MCP 不存在。");
  if (status === 429) return new AppError("RATE_LIMITED", "子 MCP 请求过于频繁。");
  if (status === 400) return new AppError("INVALID_PARAMS", "子 MCP 参数不正确。");
  return new AppError("UPSTREAM_UNAVAILABLE", "子 MCP 暂时不可用。");
}

function parseJsonRpc(
  text: string,
  contentType: string | null,
  id: unknown,
): JsonRpcMessage {
  if (contentType?.includes("text/event-stream")) {
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (!data) continue;
      const message = JSON.parse(data) as JsonRpcMessage & { id?: unknown };
      if (message.id === id) return message;
    }
    throw new Error("missing JSON-RPC response");
  }
  const message = JSON.parse(text) as JsonRpcMessage & { id?: unknown };
  if (Array.isArray(message) || message.id !== id) {
    throw new Error("unexpected JSON-RPC response");
  }
  return message;
}

function asToolResult(value: unknown): McpToolResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AppError("UPSTREAM_UNAVAILABLE", "子 MCP 返回了无效的工具结果。");
  }
  const result = value as Record<string, unknown>;
  if (!Array.isArray(result.content)) {
    throw new AppError("UPSTREAM_UNAVAILABLE", "子 MCP 返回了无效的工具结果。");
  }
  return {
    content: result.content as McpToolResult["content"],
    ...(result.structuredContent && typeof result.structuredContent === "object"
      ? { structuredContent: result.structuredContent as Record<string, unknown> }
      : {}),
    ...(typeof result.isError === "boolean" ? { isError: result.isError } : {}),
  };
}
