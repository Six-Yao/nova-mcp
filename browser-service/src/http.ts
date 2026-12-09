import { randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { timingSafeEqual } from "node:crypto";
import { asBrowserError, BrowserError } from "./errors.js";
import { BrowserSessionManager } from "./session.js";

const MAX_CONTROL_BODY = 32 * 1024;
const MAX_ACTION_BODY = 256 * 1024;

export interface BrowserHttpOptions {
  manager: BrowserSessionManager;
  serviceToken: string;
  logger: {
    info(message: string, fields?: Record<string, unknown>): void;
    warn(message: string, fields?: Record<string, unknown>): void;
    error(message: string, fields?: Record<string, unknown>): void;
  };
}

export function createBrowserHttpServer(options: BrowserHttpOptions): Server {
  return createServer((request, response) => {
    const requestId = randomUUID();
    const startedAt = Date.now();
    response.once("finish", () => {
      options.logger.info("browser service request", {
        requestId,
        method: request.method,
        path: request.url?.split("?")[0],
        status: response.statusCode,
        durationMs: Date.now() - startedAt,
      });
    });
    void route(options, request, response, requestId).catch((error) => {
      const appError = asBrowserError(error);
      options.logger.error("browser service request failed", {
        requestId,
        method: request.method,
        path: request.url?.split("?")[0],
        code: appError.code,
      });
      sendJson(response, appError.status, {
        error: {
          code: appError.code,
          message: appError.message,
        },
      });
    });
  });
}

async function route(
  options: BrowserHttpOptions,
  request: IncomingMessage,
  response: ServerResponse,
  requestId: string,
): Promise<void> {
  const url = new URL(request.url ?? "/", "http://browser.internal");
  const method = request.method ?? "GET";
  if (method === "GET" && url.pathname === "/healthz") {
    sendJson(response, 200, { ok: true });
    return;
  }
  requireServiceToken(request, options.serviceToken);

  if (method === "POST" && url.pathname === "/v1/sessions") {
    const body = await readJson(request, MAX_CONTROL_BODY);
    const created = await options.manager.create({
      sessionId: body.sessionId as string,
      userId: body.userId as string,
      castgc: body.castgc as string,
      authOrigin: body.authOrigin as string,
      allowedOrigins: body.allowedOrigins as string[],
      limits: body.limits as never,
    });
    sendJson(response, 201, { expiresAt: created.expiresAt.toISOString() });
    return;
  }

  const actionMatch = /^\/v1\/sessions\/([^/]+)\/actions$/.exec(url.pathname);
  if (method === "POST" && actionMatch?.[1]) {
    const body = await readJson(request, MAX_ACTION_BODY);
    const result = await options.manager.action(
      decodeURIComponent(actionMatch[1]),
      body,
    );
    sendJson(response, 200, result);
    return;
  }

  const heartbeatMatch = /^\/v1\/sessions\/([^/]+)\/heartbeat$/.exec(url.pathname);
  if (method === "POST" && heartbeatMatch?.[1]) {
    await options.manager.heartbeat(decodeURIComponent(heartbeatMatch[1]));
    sendJson(response, 200, { ok: true });
    return;
  }

  const sessionMatch = /^\/v1\/sessions\/([^/]+)$/.exec(url.pathname);
  if (method === "DELETE" && sessionMatch?.[1]) {
    await options.manager.close(
      decodeURIComponent(sessionMatch[1]),
      "client_closed",
    );
    response.writeHead(204);
    response.end();
    return;
  }

  throw new BrowserError("INVALID_REQUEST", "请求路径不存在。");
  void requestId;
}

function requireServiceToken(
  request: IncomingMessage,
  expected: string,
): void {
  const header = request.headers.authorization;
  const match = header ? /^Bearer\s+(.+)$/i.exec(header) : null;
  const provided = match?.[1]?.trim() ?? "";
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    throw new BrowserError("AUTH_REQUIRED", "服务凭据无效。");
  }
}

async function readJson(
  request: IncomingMessage,
  limit: number,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > limit) {
      throw new BrowserError("PAYLOAD_TOO_LARGE", "请求体过大。");
    }
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.trim().length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new BrowserError("INVALID_REQUEST", "JSON 格式不正确。");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BrowserError("INVALID_REQUEST", "请求体必须为对象。");
  }
  return parsed as Record<string, unknown>;
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  if (response.headersSent) return;
  const payload = Buffer.from(JSON.stringify(body));
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(payload.length),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(payload);
}
