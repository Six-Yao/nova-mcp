import {
  AppError,
  type Logger,
} from "../core/api.js";
import { mapBrowserServiceCode } from "./policy.js";
import type {
  BrowserAction,
  BrowserActionResult,
  BrowserClient,
  BrowserCreateSessionInput,
  BrowserSessionInfo,
} from "./types.js";

const MAX_CONTROL_RESPONSE_BYTES = 16 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 35_000;

export interface HttpBrowserClientOptions {
  baseUrl: URL;
  serviceToken: string;
  logger: Logger;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export class HttpBrowserClient implements BrowserClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: HttpBrowserClientOptions) {
    this.fetchImpl = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async create(input: BrowserCreateSessionInput): Promise<BrowserSessionInfo> {
    const body = await this.request(
      "POST",
      "/v1/sessions",
      input as unknown as Record<string, unknown>,
    );
    if (typeof body.expiresAt !== "string") {
      throw new AppError("BROWSER_UNAVAILABLE", "浏览器服务返回了无效会话。");
    }
    const expiresAt = new Date(body.expiresAt);
    if (Number.isNaN(expiresAt.getTime())) {
      throw new AppError("BROWSER_UNAVAILABLE", "浏览器服务返回了无效过期时间。");
    }
    return { expiresAt };
  }

  async action(
    sessionId: string,
    action: BrowserAction,
  ): Promise<BrowserActionResult> {
    return this.request(
      "POST",
      `/v1/sessions/${encodeURIComponent(sessionId)}/actions`,
      action,
    ) as Promise<BrowserActionResult>;
  }

  async heartbeat(sessionId: string): Promise<void> {
    await this.request(
      "POST",
      `/v1/sessions/${encodeURIComponent(sessionId)}/heartbeat`,
      {},
    );
  }

  async close(sessionId: string, reason: string): Promise<void> {
    await this.request(
      "DELETE",
      `/v1/sessions/${encodeURIComponent(sessionId)}`,
      { reason },
    );
  }

  private async request(
    method: string,
    path: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.fetchImpl(new URL(path, this.options.baseUrl), {
        method,
        headers: {
          authorization: `Bearer ${this.options.serviceToken}`,
          "content-type": "application/json",
        },
        body: method === "DELETE" ? undefined : JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      this.options.logger.warn("browser service unavailable", { path, method });
      throw new AppError("BROWSER_UNAVAILABLE", "浏览器服务不可用。", {
        cause: error,
      });
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new AppError("BROWSER_UNAVAILABLE", "浏览器服务返回了重定向。");
    }
    const text = await readResponse(response);
    let parsed: unknown;
    try {
      parsed = text.length === 0 ? {} : JSON.parse(text);
    } catch {
      throw new AppError("BROWSER_UNAVAILABLE", "浏览器服务返回了无效响应。");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new AppError("BROWSER_UNAVAILABLE", "浏览器服务返回了无效响应。");
    }
    const payload = parsed as Record<string, unknown>;
    if (!response.ok) {
      const error = payload.error;
      const errorBody =
        error && typeof error === "object" && !Array.isArray(error)
          ? (error as Record<string, unknown>)
          : {};
      throw new AppError(
        mapBrowserServiceCode(errorBody.code),
        typeof errorBody.message === "string"
          ? errorBody.message
          : "浏览器操作失败。",
      );
    }
    return payload;
  }
}

async function readResponse(response: Response): Promise<string> {
  const length = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_CONTROL_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new AppError("RESPONSE_TOO_LARGE", "浏览器响应超过大小限制。");
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_CONTROL_RESPONSE_BYTES) {
    throw new AppError("RESPONSE_TOO_LARGE", "浏览器响应超过大小限制。");
  }
  return buffer.toString("utf8");
}
