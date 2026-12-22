import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  AppError,
  BROWSER_SCOPE,
  NOVA_VERSION,
  applySecurityHeaders,
  asAppError,
  bearerToken,
  headerValue,
  isSameOriginRequest,
  parseScopes,
  parseCookies,
  publicJwk,
  readBody,
  readForm,
  readJson,
  redirect,
  sendError,
  sendHtml,
  sendJson,
  serializeCookie,
  clearCookie,
  statusForError,
  wantsHtml,
  type AppConfig,
  type AuthContext,
  type Clock,
  type Logger,
} from "../core/api.js";
import type { FileDeliveryService, SessionService } from "../auth/api.js";
import {
  isValidClientId,
  type AuthorizeRequest,
  type OAuthService,
} from "../oauth/api.js";
import {
  PortalCookieCodec,
  renderApp,
  renderConsent,
  renderDashboard,
  renderDocsApi,
  renderDocsApiResource,
  renderDocsData,
  renderDocsFileDelivery,
  renderDocsIdentity,
  renderDocsOverview,
  renderDocsQuickStart,
  renderDocsRegistration,
  renderErrorPage,
  renderHome,
  renderLogin,
  type PageUser,
} from "../portal/api.js";
import {
  McpTools,
  ManagedMcpProxy,
  toolError,
  type McpToolContext,
} from "../mcp/api.js";
import type { DataPlane } from "../data/api.js";

const PORTAL_COOKIE = "nova_portal";
const LOGIN_STATE_COOKIE = "nova_login_state";
const MAX_FILE_DELIVERY_BODY_BYTES = 16 * 1024;

export interface ServerOptions {
  config: AppConfig;
  logger: Logger;
  clock: Clock;
  sessions: SessionService;
  oauth: OAuthService;
  portalCookie: PortalCookieCodec;
  tools: McpTools;
  proxy: ManagedMcpProxy;
  data: DataPlane;
  fileDeliveries: FileDeliveryService;
}

interface RequestState {
  requestId: string;
}

interface McpAuthState {
  auth: AuthContext | null;
  agentSessionId: string | null;
  sessionToken: string | null;
  viaBearer: boolean;
}

function decodePathSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new AppError("NOT_FOUND", "路径不存在。");
  }
}

function safeReturnTo(value: string | null | undefined, origin: string): string {
  const fallback = "/dashboard";
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) {
    return fallback;
  }
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin) return fallback;
    return `${url.pathname}${url.search}`;
  } catch {
    return fallback;
  }
}

function parsePrincipal(value: string | null): { kind: "agent" | "oauth_client"; id: string } {
  if (!value) throw new AppError("INVALID_INPUT", "缺少 principal。");
  const index = value.indexOf(":");
  if (index <= 0) throw new AppError("INVALID_INPUT", "principal 格式不正确。");
  const kind = value.slice(0, index);
  const id = value.slice(index + 1);
  if ((kind !== "agent" && kind !== "oauth_client") || id.length === 0) {
    throw new AppError("INVALID_INPUT", "principal 格式不正确。");
  }
  return { kind, id };
}

function requireFileToken(request: IncomingMessage): string {
  const token = bearerToken(request);
  if (!token) throw new AppError("AUTH_REQUIRED", "缺少 file token。");
  return token;
}

function rejectUnexpectedBody(request: IncomingMessage): void {
  if (headerValue(request, "transfer-encoding") !== null) {
    throw new AppError("UNSUPPORTED_MEDIA_TYPE", "该端点不接受请求体。");
  }
  const raw = headerValue(request, "content-length");
  if (raw === null) return;
  const length = Number(raw);
  if (!Number.isFinite(length) || length < 0) {
    throw new AppError("INVALID_INPUT", "Content-Length 格式不正确。");
  }
  if (length > 0) {
    throw new AppError("UNSUPPORTED_MEDIA_TYPE", "该端点不接受请求体。");
  }
}

async function readFileDeliveryMetadata(
  request: IncomingMessage,
): Promise<Record<string, unknown>> {
  const rawContentType = headerValue(request, "content-type");
  const mediaType =
    rawContentType?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (mediaType !== "" && mediaType !== "application/json") {
    throw new AppError(
      "UNSUPPORTED_MEDIA_TYPE",
      "文件控制面只接受 JSON 元数据。",
    );
  }
  const rawLength = headerValue(request, "content-length");
  if (rawLength !== null) {
    const length = Number(rawLength);
    if (!Number.isFinite(length) || length < 0) {
      throw new AppError("INVALID_INPUT", "Content-Length 格式不正确。");
    }
    if (length > MAX_FILE_DELIVERY_BODY_BYTES) {
      throw new AppError("PAYLOAD_TOO_LARGE", "请求体过大。");
    }
  }
  const text = (
    await readBody(request, MAX_FILE_DELIVERY_BODY_BYTES)
  ).toString("utf8");
  if (text.trim().length === 0) {
    if (mediaType === "application/json") return {};
    throw new AppError(
      "UNSUPPORTED_MEDIA_TYPE",
      "文件控制面只接受 JSON 元数据。",
    );
  }
  if (mediaType === "") {
    throw new AppError(
      "UNSUPPORTED_MEDIA_TYPE",
      "文件控制面只接受 JSON 元数据。",
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppError("INVALID_INPUT", "JSON 格式不正确。");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AppError("INVALID_INPUT", "请求体必须是 JSON 对象。");
  }
  return parsed as Record<string, unknown>;
}

function assertMetadataKeys(
  body: Record<string, unknown>,
  allowed: readonly string[],
): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      throw new AppError("INVALID_INPUT", "请求包含未声明字段。");
    }
  }
}

function oauthError(error: unknown): { status: number; body: Record<string, string> } {
  const appError = asAppError(error);
  const map: Record<string, string> = {
    INVALID_CLIENT: "invalid_client",
    INVALID_GRANT: "invalid_grant",
    INVALID_REQUEST: "invalid_request",
    INVALID_INPUT: "invalid_request",
    ACCESS_DENIED: "access_denied",
    AUTH_REQUIRED: "invalid_grant",
    NO_ACTIVE_SESSION: "invalid_grant",
  };
  if (appError.code === "INTERNAL") {
    return {
      status: 500,
      body: { error: "server_error", error_description: "服务器内部错误。" },
    };
  }
  return {
    status:
      appError.code === "INVALID_CLIENT" || appError.code === "AUTH_REQUIRED"
        ? 401
        : appError.code === "ACCESS_DENIED"
          ? 403
          : 400,
    body: {
      error: map[appError.code] ?? "invalid_request",
      error_description: appError.expose ? appError.message : "请求失败。",
    },
  };
}

function basicClientId(header: string | null): string | null {
  if (!header) return null;
  const match = /^Basic\s+(.+)$/i.exec(header);
  if (!match?.[1]) return null;
  try {
    const decoded = Buffer.from(match[1], "base64").toString("utf8");
    return decoded.slice(0, decoded.indexOf(":"));
  } catch {
    return null;
  }
}

function oauthCors(headers: Record<string, string> = {}): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    ...headers,
  };
}

function authorizeRequestFromValues(
  values: {
    client_id?: string | null;
    redirect_uri?: string | null;
    response_type?: string | null;
    scope?: string | null;
    state?: string | null;
    code_challenge?: string | null;
    code_challenge_method?: string | null;
  },
): AuthorizeRequest {
  return {
    clientId: values.client_id ?? "",
    redirectUri: values.redirect_uri ?? "",
    responseType: values.response_type ?? "",
    scope: values.scope ?? "",
    ...(values.state ? { state: values.state } : {}),
    codeChallenge: values.code_challenge ?? "",
    codeChallengeMethod: values.code_challenge_method ?? "",
  };
}

export function createHttpServer(options: ServerOptions): Server {
  return createServer((request, response) => {
    const state = { requestId: randomUUID() };
    const startedAt = Date.now();
    response.once("finish", () => {
      options.logger.info("http request", {
        requestId: state.requestId,
        method: request.method,
        path: request.url?.split("?")[0],
        status: response.statusCode,
        durationMs: Date.now() - startedAt,
      });
    });
    void route(options, request, response, state).catch((error) =>
      handleRouteError(options, request, response, state, error),
    );
  });
}

async function route(
  options: ServerOptions,
  request: IncomingMessage,
  response: ServerResponse,
  state: RequestState,
): Promise<void> {
  const url = new URL(request.url ?? "/", options.config.publicBaseUrl);
  const method = request.method ?? "GET";
  applySecurityHeaders(response);

  if (method === "OPTIONS" && isOAuthPath(url.pathname)) {
    response.writeHead(204, oauthCors());
    response.end();
    return;
  }

  if (url.pathname === "/healthz") {
    sendJson(response, 200, { ok: true, version: NOVA_VERSION });
    return;
  }

  if (url.pathname === "/.well-known/nova-jwks.json" || url.pathname === "/oauth/jwks.json") {
    sendJson(
      response,
      200,
      { keys: [publicJwk(options.config.keyRing)] },
      { "Cache-Control": "public, max-age=300" },
    );
    return;
  }
  if (url.pathname === "/.well-known/oauth-authorization-server") {
    sendJson(response, 200, options.oauth.metadata(), oauthCors({ "Cache-Control": "public, max-age=300" }));
    return;
  }
  if (url.pathname === "/.well-known/oauth-protected-resource") {
    sendJson(
      response,
      200,
      options.oauth.protectedResourceMetadata(),
      oauthCors({ "Cache-Control": "public, max-age=300" }),
    );
    return;
  }

  if (method === "GET" && url.pathname === "/") {
    const current = await currentBrowser(options, request);
    const mcps = await options.sessions.listPublishedManagedMcps();
    sendHtml(
      response,
      200,
      renderHome({
        mcps,
        user: current?.page ?? null,
        baseUrl: options.config.publicBaseUrl.toString(),
      }),
    );
    return;
  }
  if (method === "GET" && (url.pathname === "/docs" || url.pathname.startsWith("/docs/"))) {
    const current = await currentBrowser(options, request);
    const docsInput = {
      baseUrl: options.config.publicBaseUrl.toString().replace(/\/$/, ""),
      resources: options.data.catalog(),
      user: current?.page ?? null,
    };
    const apiResourceMatch =
      /^\/docs\/api\/([^/]+)\/([^/]+)$/.exec(url.pathname);
    let apiResourcePage: string | null = null;
    if (apiResourceMatch) {
      try {
        apiResourcePage = renderDocsApiResource(
          docsInput,
          decodeURIComponent(apiResourceMatch[1]!),
          decodeURIComponent(apiResourceMatch[2]!),
        );
      } catch {
        apiResourcePage = null;
      }
    }
    const page =
      apiResourcePage ??
      (url.pathname === "/docs"
        ? renderDocsOverview(docsInput)
        : url.pathname === "/docs/quick-start"
          ? renderDocsQuickStart(docsInput)
          : url.pathname === "/docs/identity"
            ? renderDocsIdentity(docsInput)
            : url.pathname === "/docs/file-delivery"
              ? renderDocsFileDelivery(docsInput)
              : url.pathname === "/docs/data"
                ? renderDocsData(docsInput)
                : url.pathname === "/docs/api"
                  ? renderDocsApi(docsInput)
                  : url.pathname === "/docs/registration"
                    ? renderDocsRegistration(docsInput)
                    : null);
    if (!page) throw new AppError("NOT_FOUND", "文档页面不存在。");
    sendHtml(response, 200, page);
    return;
  }
  if (method === "GET" && url.pathname === "/login") {
    const current = await currentBrowser(options, request);
    const returnTo = safeReturnTo(
      url.searchParams.get("returnTo"),
      options.config.publicBaseUrl.origin,
    );
    if (current?.page.njuSessionActive) {
      redirect(response, returnTo);
      return;
    }
    const loginState = await options.sessions.beginBrowserLogin(returnTo);
    response.setHeader(
      "Set-Cookie",
      serializeCookie(LOGIN_STATE_COOKIE, loginState.state, {
        maxAgeSeconds: 600,
        secure: options.config.cookieSecure,
        httpOnly: true,
        sameSite: "Lax",
      }),
    );
    sendHtml(response, 200, renderLogin(returnTo, loginState.state));
    return;
  }
  if (method === "POST" && url.pathname === "/login") {
    if (!isSameOriginRequest(request, options.config.publicBaseUrl.origin)) {
      throw new AppError("ACCESS_DENIED", "跨站登录请求已拒绝。");
    }
    const form = await readForm(request);
    const cookies = parseCookies(request.headers.cookie);
    const state = form.get("state") ?? cookies[LOGIN_STATE_COOKIE] ?? "";
    let returnTo = safeReturnTo(
      form.get("returnTo"),
      options.config.publicBaseUrl.origin,
    );
    try {
      const storedReturnTo = await options.sessions.completeBrowserLogin(state);
      if (storedReturnTo) {
        returnTo = safeReturnTo(storedReturnTo, options.config.publicBaseUrl.origin);
      }
    } catch {
      const loginState = await options.sessions.beginBrowserLogin(returnTo);
      response.setHeader(
        "Set-Cookie",
        serializeCookie(LOGIN_STATE_COOKIE, loginState.state, {
          maxAgeSeconds: 600,
          secure: options.config.cookieSecure,
          httpOnly: true,
          sameSite: "Lax",
        }),
      );
      sendHtml(
        response,
        401,
        renderLogin(returnTo, loginState.state, "登录请求已过期，请重新提交。"),
      );
      return;
    }
    const username = form.get("username")?.trim() ?? "";
    const password = form.get("password") ?? "";
    if (!username || !password) {
      const loginState = await options.sessions.beginBrowserLogin(returnTo);
      response.setHeader(
        "Set-Cookie",
        serializeCookie(LOGIN_STATE_COOKIE, loginState.state, {
          maxAgeSeconds: 600,
          secure: options.config.cookieSecure,
          httpOnly: true,
          sameSite: "Lax",
        }),
      );
      sendHtml(response, 400, renderLogin(returnTo, loginState.state, "请输入学号和密码。"));
      return;
    }
    try {
      const login = await options.sessions.loginBrowser(username, password);
      const cookie = options.portalCookie.encode(
        login.user.id,
        options.config.portalSessionTtlSeconds,
      );
      response.setHeader("Set-Cookie", [
        serializeCookie(PORTAL_COOKIE, cookie, {
          maxAgeSeconds: options.config.portalSessionTtlSeconds,
          secure: options.config.cookieSecure,
          httpOnly: true,
          sameSite: "Lax",
        }),
        clearCookie(LOGIN_STATE_COOKIE, options.config.cookieSecure),
      ]);
      redirect(response, returnTo);
    } catch (error) {
      const appError = asAppError(error);
      const loginState = await options.sessions.beginBrowserLogin(returnTo);
      response.setHeader(
        "Set-Cookie",
        serializeCookie(LOGIN_STATE_COOKIE, loginState.state, {
          maxAgeSeconds: 600,
          secure: options.config.cookieSecure,
          httpOnly: true,
          sameSite: "Lax",
        }),
      );
      sendHtml(
        response,
        appError.status === 500 ? 500 : 401,
        renderLogin(
          returnTo,
          loginState.state,
          appError.expose ? appError.message : "登录失败。",
        ),
      );
    }
    return;
  }
  if (method === "POST" && url.pathname === "/logout") {
    if (!isSameOriginRequest(request, options.config.publicBaseUrl.origin)) {
      throw new AppError("ACCESS_DENIED", "跨站退出请求已拒绝。");
    }
    const current = await currentBrowser(options, request);
    if (current) await options.sessions.logout(current.page.user.id);
    redirect(response, "/", 303, {
      "Set-Cookie": clearCookie(PORTAL_COOKIE, options.config.cookieSecure),
    });
    return;
  }

  if (method === "POST" && url.pathname === "/oauth/clients/revoke") {
    await handleRevokeOAuthClient(options, request, response);
    return;
  }

  if (method === "GET" && url.pathname === "/dashboard") {
    const current = await currentBrowser(options, request);
    if (!current) {
      redirect(response, `/login?returnTo=${encodeURIComponent("/dashboard")}`);
      return;
    }
    const result = dashboardResult(url.searchParams.get("ok"));
    await sendDashboard(options, response, current.page, 200, result);
    return;
  }
  if (method === "POST" && url.pathname === "/dashboard/install") {
    await handleDashboardInstall(options, request, response);
    return;
  }
  if (method === "POST" && url.pathname === "/dashboard/uninstall") {
    await handleDashboardUninstall(options, request, response);
    return;
  }

  const appMatch = /^\/apps\/([^/]+)$/.exec(url.pathname);
  if (method === "GET" && appMatch?.[1]) {
    const slug = decodePathSegment(appMatch[1]);
    const current = await currentBrowser(options, request);
    if (!current) {
      redirect(
        response,
        `/login?returnTo=${encodeURIComponent(`${url.pathname}${url.search}`)}`,
      );
      return;
    }
    const mcp = await options.sessions.getManagedMcpBySlug(slug);
    if (!mcp || mcp.status !== "published") {
      sendHtml(response, 404, renderErrorPage({ status: 404, message: "MCP 不存在。" }));
      return;
    }
    const [installations, agents, clients] = await Promise.all([
      options.sessions.listInstallations(current.page.user.id),
      options.sessions.listAgents(current.page.user.id),
      options.oauth.listClientGrantsForUser(current.page.user.id),
    ]);
    sendHtml(
      response,
      200,
      renderApp({
        user: current.page,
        mcp,
        agents,
        clients,
        installations,
      }),
    );
    return;
  }

  if (url.pathname === "/oauth/authorize" && (method === "GET" || method === "POST")) {
    await handleAuthorize(options, request, response, state, url, method);
    return;
  }
  if (method === "POST" && url.pathname === "/oauth/token") {
    await handleToken(options, request, response);
    return;
  }
  if (method === "POST" && url.pathname === "/oauth/register") {
    await handleRegister(options, request, response);
    return;
  }

  if (url.pathname === "/mcp" && (method === "POST" || method === "GET" || method === "DELETE")) {
    await handleSelfMcp(options, request, response, state, url, method);
    return;
  }
  if (url.pathname.startsWith("/mcp/") && ["POST", "GET", "DELETE"].includes(method)) {
    const slug = url.pathname.slice("/mcp/".length);
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) {
      throw new AppError("NOT_FOUND", "MCP 不存在。");
    }
    await handleManagedMcp(options, request, response, state, url, slug);
    return;
  }

  if (method === "GET" && url.pathname === "/nju/v1/resources") {
    const token = bearerToken(request);
    if (!token) throw new AppError("AUTH_REQUIRED", "缺少 data token。");
    const body = await options.data.discover(token);
    sendJson(response, 200, body, { "Cache-Control": "private, no-store" });
    return;
  }
  const resourceMatch = /^\/nju\/v1\/resources\/([^/]+)\/([^/]+)$/.exec(url.pathname);
  if (method === "GET" && resourceMatch?.[1] && resourceMatch[2]) {
    const token = bearerToken(request);
    if (!token) throw new AppError("AUTH_REQUIRED", "缺少 data token。");
    const params = Object.create(null) as Record<string, string>;
    for (const [key, value] of url.searchParams) {
      if (Object.hasOwn(params, key)) {
        throw new AppError("INVALID_PARAMS", "参数不能重复。");
      }
      params[key] = value;
    }
    const envelope = await options.data.read({
      token,
      namespace: decodePathSegment(resourceMatch[1]),
      resource: decodePathSegment(resourceMatch[2]),
      params,
      requestId: state.requestId,
    });
    sendJson(response, 200, envelope, { "Cache-Control": "private, no-store" });
    return;
  }

  if (url.pathname === "/nova/v1/file-deliveries") {
    const token = requireFileToken(request);
    if (method !== "POST") {
      throw new AppError("METHOD_NOT_ALLOWED", "不支持该方法。");
    }
    const body = await readFileDeliveryMetadata(request);
    assertMetadataKeys(body, ["filename"]);
    const result = await options.fileDeliveries.create({
      token,
      filename: body.filename,
      requestId: state.requestId,
    });
    sendJson(response, 201, result, {
      "Cache-Control": "private, no-store",
    });
    return;
  }
  const fileDeliveryMatch =
    /^\/nova\/v1\/file-deliveries\/([^/]+)(?:\/(download))?$/.exec(
      url.pathname,
    );
  if (fileDeliveryMatch?.[1]) {
    const token = requireFileToken(request);
    const deliveryId = decodePathSegment(fileDeliveryMatch[1]);
    const action = fileDeliveryMatch[2] ?? null;
    if (action === "download") {
      if (method !== "POST") {
        throw new AppError("METHOD_NOT_ALLOWED", "不支持该方法。");
      }
      rejectUnexpectedBody(request);
      const result = await options.fileDeliveries.download({
        token,
        deliveryId,
        requestId: state.requestId,
      });
      sendJson(response, 200, result, {
        "Cache-Control": "private, no-store",
      });
      return;
    }
    if (method !== "DELETE") {
      throw new AppError("METHOD_NOT_ALLOWED", "不支持该方法。");
    }
    rejectUnexpectedBody(request);
    await options.fileDeliveries.remove({
      token,
      deliveryId,
      requestId: state.requestId,
    });
    response.writeHead(204, { "Cache-Control": "private, no-store" });
    response.end();
    return;
  }

  throw new AppError("NOT_FOUND", "页面不存在。");
}

interface DashboardResult {
  message?: string;
  messageTone?: "info" | "ok" | "warn" | "error";
}

function dashboardResult(ok: string | null): DashboardResult {
  if (ok === "installed") {
    return { message: "连接已更新。", messageTone: "ok" };
  }
  if (ok === "uninstalled") {
    return { message: "连接已撤销。", messageTone: "ok" };
  }
  if (ok === "revoked") {
    return { message: "授权已撤销。", messageTone: "ok" };
  }
  return {};
}

async function sendDashboard(
  options: ServerOptions,
  response: ServerResponse,
  user: PageUser,
  status: number,
  result: DashboardResult = {},
): Promise<void> {
  const [installations, availableMcps, agents, clients, boxConnection] =
    await Promise.all([
      options.sessions.listInstallations(user.user.id),
      options.sessions.listAvailableManagedMcpsForUser(user.user.id),
      options.sessions.listAgents(user.user.id),
      options.oauth.listClientGrantsForUser(user.user.id),
      options.sessions.boxConnectionState(user.user.id),
    ]);
  sendHtml(
    response,
    status,
    renderDashboard({
      user,
      installations,
      availableMcps,
      agents,
      clients,
      boxConnection,
      ...result,
    }),
  );
}

async function dashboardWriteUser(
  options: ServerOptions,
  request: IncomingMessage,
  response: ServerResponse,
  returnTo = "/dashboard",
): Promise<PageUser | null> {
  const current = await currentBrowser(options, request);
  if (!current || !current.page.njuSessionActive) {
    redirect(
      response,
      `/login?returnTo=${encodeURIComponent(returnTo)}`,
    );
    return null;
  }
  return current.page;
}

async function handleDashboardInstall(
  options: ServerOptions,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (!isSameOriginRequest(request, options.config.publicBaseUrl.origin)) {
    throw new AppError("ACCESS_DENIED", "跨站安装请求已拒绝。");
  }
  const user = await dashboardWriteUser(options, request, response);
  if (!user) return;
  try {
    const form = await readForm(request);
    const slug = (form.get("slug") ?? "").trim();
    if (!slug) throw new AppError("INVALID_INPUT", "缺少 MCP。");
    const principal = parsePrincipal(form.get("principal"));
    const mcp = await options.sessions.getManagedMcpBySlug(slug);
    if (!mcp || mcp.status !== "published") {
      throw new AppError("NOT_FOUND", "MCP 不存在。");
    }
    let scopes = mcp.allowedScopes;
    if (principal.kind === "oauth_client") {
      const granted = new Set(
        await options.oauth.authorizedScopes(user.user.id, principal.id),
      );
      scopes = mcp.allowedScopes.filter((scope) => granted.has(scope));
    }
    if (
      scopes.includes(BROWSER_SCOPE) &&
      form.get("risk_ack") !== "1"
    ) {
      throw new AppError(
        "ACCESS_DENIED",
        "安装浏览器 MCP 前必须确认高风险说明。",
      );
    }
    await options.sessions.installManagedMcp({
      userId: user.user.id,
      principal,
      slug,
      scopes,
      ...(form.get("risk_ack") === "1" ? { riskAcknowledged: true } : {}),
    });
    redirect(response, "/dashboard?ok=installed#installed");
  } catch (error) {
    const appError = asAppError(error);
    await sendDashboard(options, response, user, appError.status, {
      message: appError.expose ? appError.message : "安装失败。",
      messageTone: "error",
    });
  }
}

async function handleDashboardUninstall(
  options: ServerOptions,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (!isSameOriginRequest(request, options.config.publicBaseUrl.origin)) {
    throw new AppError("ACCESS_DENIED", "跨站卸载请求已拒绝。");
  }
  const user = await dashboardWriteUser(options, request, response);
  if (!user) return;
  try {
    const form = await readForm(request);
    const slug = (form.get("slug") ?? "").trim();
    if (!slug) throw new AppError("INVALID_INPUT", "缺少 MCP。");
    const principal = parsePrincipal(form.get("principal"));
    const removed = await options.sessions.uninstallManagedMcp({
      userId: user.user.id,
      principal,
      slug,
    });
    if (!removed) throw new AppError("NOT_FOUND", "连接不存在。");
    redirect(response, "/dashboard?ok=uninstalled#installed");
  } catch (error) {
    const appError = asAppError(error);
    await sendDashboard(options, response, user, appError.status, {
      message: appError.expose ? appError.message : "卸载失败。",
      messageTone: "error",
    });
  }
}

async function handleAuthorize(
  options: ServerOptions,
  request: IncomingMessage,
  response: ServerResponse,
  state: RequestState,
  url: URL,
  method: string,
): Promise<void> {
  let values: {
    client_id?: string | null;
    redirect_uri?: string | null;
    response_type?: string | null;
    scope?: string | null;
    state?: string | null;
    code_challenge?: string | null;
    code_challenge_method?: string | null;
  };
  let decision: string | null = null;
  let deviceLabel: string | null = null;
  let riskAcknowledged = false;
  if (method === "GET") {
    values = {
      client_id: url.searchParams.get("client_id"),
      redirect_uri: url.searchParams.get("redirect_uri"),
      response_type: url.searchParams.get("response_type"),
      scope: url.searchParams.get("scope"),
      state: url.searchParams.get("state"),
      code_challenge: url.searchParams.get("code_challenge"),
      code_challenge_method: url.searchParams.get("code_challenge_method"),
    };
  } else {
    if (!isSameOriginRequest(request, options.config.publicBaseUrl.origin)) {
      throw new AppError("ACCESS_DENIED", "跨站授权请求已拒绝。");
    }
    const form = await readForm(request);
    decision = form.get("decision");
    deviceLabel = form.get("device_label");
    riskAcknowledged = form.get("risk_ack") === "1";
    values = {
      client_id: form.get("client_id"),
      redirect_uri: form.get("redirect_uri"),
      response_type: form.get("response_type"),
      scope: form.get("scope"),
      state: form.get("state"),
      code_challenge: form.get("code_challenge"),
      code_challenge_method: form.get("code_challenge_method"),
    };
  }
  const authorize = authorizeRequestFromValues(values);
  const client = await options.oauth.validateAuthorizeRequest(authorize);
  const current = await currentBrowser(options, request);
  if (!current) {
    if (method === "GET") {
      redirect(
        response,
        `/login?returnTo=${encodeURIComponent(`${url.pathname}${url.search}`)}`,
      );
      return;
    }
    sendHtml(
      response,
      401,
      renderErrorPage({ status: 401, message: "登录已过期，请重新登录后授权。" }),
    );
    return;
  }
  if (!current.page.njuSessionActive) {
    if (method === "GET") {
      redirect(
        response,
        `/login?returnTo=${encodeURIComponent(`${url.pathname}${url.search}`)}`,
      );
      return;
    }
    sendHtml(
      response,
      401,
      renderErrorPage({ status: 401, message: "南京大学会话已失效，请重新登录。" }),
    );
    return;
  }
  if (method === "GET") {
    sendHtml(
      response,
      200,
      renderConsent({
        user: current.page,
        client,
        params: {
          client_id: authorize.clientId,
          redirect_uri: authorize.redirectUri,
          response_type: authorize.responseType,
          scope: authorize.scope,
          ...(authorize.state ? { state: authorize.state } : {}),
          code_challenge: authorize.codeChallenge,
          code_challenge_method: authorize.codeChallengeMethod,
        },
      }),
    );
    return;
  }

  if (decision === "deny") {
    const target = new URL(authorize.redirectUri);
    target.searchParams.set("error", "access_denied");
    if (authorize.state) target.searchParams.set("state", authorize.state);
    redirect(response, target.toString());
    return;
  }
  if (
    parseScopes(authorize.scope).includes(BROWSER_SCOPE) &&
    !riskAcknowledged
  ) {
    sendHtml(
      response,
      400,
      renderConsent({
        user: current.page,
        client,
        params: {
          client_id: authorize.clientId,
          redirect_uri: authorize.redirectUri,
          response_type: authorize.responseType,
          scope: authorize.scope,
          ...(authorize.state ? { state: authorize.state } : {}),
          code_challenge: authorize.codeChallenge,
          code_challenge_method: authorize.codeChallengeMethod,
        },
        error: "授权浏览器能力前必须确认高风险说明。",
      }),
    );
    return;
  }
  const result = await options.oauth.authorize({
    ...authorize,
    userId: current.page.user.id,
    deviceLabel,
  });
  void state;
  redirect(response, result.redirectUrl);
}

async function handleRevokeOAuthClient(
  options: ServerOptions,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (!isSameOriginRequest(request, options.config.publicBaseUrl.origin)) {
    throw new AppError("ACCESS_DENIED", "跨站撤销请求已拒绝。");
  }
  const current = await currentBrowser(options, request);
  if (!current || !current.page.njuSessionActive) {
    redirect(
      response,
      `/login?returnTo=${encodeURIComponent("/dashboard")}`,
    );
    return;
  }
  const form = await readForm(request);
  const clientId = form.get("client_id") ?? "";
  if (!isValidClientId(clientId)) {
    throw new AppError("INVALID_INPUT", "client_id 格式不正确。");
  }
  await options.sessions.revokeOAuthClientGrant(
    current.page.user.id,
    clientId,
  );
  redirect(response, "/dashboard?ok=revoked#oauth");
}

async function handleToken(
  options: ServerOptions,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  try {
    const form = await readForm(request);
    const grantType = form.get("grant_type");
    const authorizationHeader = headerValue(request, "authorization");
    const clientId =
      form.get("client_id") || basicClientId(authorizationHeader) || "";
    if (!clientId) {
      throw new AppError("INVALID_CLIENT", "缺少 client_id。");
    }
    if (grantType === "authorization_code") {
      const token = await options.oauth.exchangeCode({
        clientId,
        clientSecret: form.get("client_secret"),
        authorizationHeader,
        code: form.get("code") ?? "",
        redirectUri: form.get("redirect_uri") ?? "",
        codeVerifier: form.get("code_verifier") ?? "",
      });
      sendJson(response, 200, token, {
        ...oauthCors(),
        "Cache-Control": "no-store",
        Pragma: "no-cache",
      });
      return;
    }
    if (grantType === "refresh_token") {
      const token = await options.oauth.refresh({
        clientId,
        clientSecret: form.get("client_secret"),
        authorizationHeader,
        refreshToken: form.get("refresh_token") ?? "",
        ...(form.get("scope") ? { scope: form.get("scope")! } : {}),
      });
      sendJson(response, 200, token, {
        ...oauthCors(),
        "Cache-Control": "no-store",
        Pragma: "no-cache",
      });
      return;
    }
    throw new AppError("INVALID_REQUEST", "不支持的 grant_type。");
  } catch (error) {
    const failure = oauthError(error);
    sendJson(response, failure.status, failure.body, oauthCors());
  }
}

async function handleRegister(
  options: ServerOptions,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  try {
    const body = await readJson<Record<string, unknown>>(request);
    if (
      typeof body.client_name !== "string" ||
      !Array.isArray(body.redirect_uris) ||
      !body.redirect_uris.every((value) => typeof value === "string")
    ) {
      throw new AppError("INVALID_INPUT", "client_name 或 redirect_uris 格式不正确。");
    }
    const method = body.token_endpoint_auth_method;
    if (
      method !== undefined &&
      method !== "none" &&
      method !== "client_secret_basic" &&
      method !== "client_secret_post"
    ) {
      throw new AppError("INVALID_INPUT", "token_endpoint_auth_method 不支持。");
    }
    const grantTypes = body.grant_types;
    if (
      grantTypes !== undefined &&
      (!Array.isArray(grantTypes) || !grantTypes.every((value) => typeof value === "string"))
    ) {
      throw new AppError("INVALID_INPUT", "grant_types 格式不正确。");
    }
    const registered = await options.oauth.registerClient({
      clientName: body.client_name,
      redirectUris: body.redirect_uris as string[],
      ...(method ? { tokenEndpointAuthMethod: method } : {}),
      ...(grantTypes ? { grantTypes: grantTypes as string[] } : {}),
    });
    sendJson(
      response,
      201,
      {
        client_id: registered.client.clientId,
        ...(registered.clientSecret ? { client_secret: registered.clientSecret } : {}),
        client_id_issued_at: Math.floor(registered.issuedAt.getTime() / 1000),
        client_secret_expires_at: 0,
        client_name: registered.client.clientName,
        redirect_uris: registered.client.redirectUris,
        grant_types: registered.client.grantTypes,
        token_endpoint_auth_method: registered.client.tokenEndpointAuthMethod,
      },
      oauthCors(),
    );
  } catch (error) {
    const failure = oauthError(error);
    sendJson(response, failure.status, failure.body, oauthCors());
  }
}

async function resolveMcpAuth(
  options: ServerOptions,
  request: IncomingMessage,
): Promise<McpAuthState> {
  const token = bearerToken(request);
  if (token) {
    const principal = await options.oauth.validateAccessToken(token);
    const auth = await options.sessions.oauthContext(
      principal.userId,
      principal.clientId,
      principal.scopes,
    );
    return {
      auth,
      agentSessionId: null,
      sessionToken: null,
      viaBearer: true,
    };
  }
  const sessionToken = headerValue(request, "mcp-session-id");
  if (sessionToken) {
    const resolved = await options.sessions.resolveAgentSession(sessionToken);
    return {
      auth: resolved.context,
      agentSessionId: resolved.sessionId,
      sessionToken,
      viaBearer: false,
    };
  }
  return { auth: null, agentSessionId: null, sessionToken: null, viaBearer: false };
}

function mcpHeaders(sessionToken: string | null): Record<string, string> {
  return sessionToken ? { "Mcp-Session-Id": sessionToken } : {};
}

function sendMcpError(
  response: ServerResponse,
  id: unknown,
  code: number,
  message: string,
  sessionToken: string | null,
): void {
  sendJson(
    response,
    200,
    { jsonrpc: "2.0", id: id ?? null, error: { code, message } },
    mcpHeaders(sessionToken),
  );
}

function setMcpAuthChallenge(
  options: ServerOptions,
  response: ServerResponse,
  invalidToken: boolean,
): void {
  if (response.headersSent) return;
  const resourceMetadata = `${options.config.publicBaseUrl.origin}/.well-known/oauth-protected-resource`;
  const error = invalidToken ? 'error="invalid_token", ' : "";
  response.setHeader(
    "WWW-Authenticate",
    `Bearer ${error}resource_metadata="${resourceMetadata}"`,
  );
}

function sendMcpAuthError(
  options: ServerOptions,
  response: ServerResponse,
  id: unknown,
  message: string,
  invalidToken: boolean,
): void {
  setMcpAuthChallenge(options, response, invalidToken);
  sendJson(
    response,
    401,
    {
      jsonrpc: "2.0",
      id: id ?? null,
      error: { code: -32001, message },
    },
    {},
  );
}

async function handleSelfMcp(
  options: ServerOptions,
  request: IncomingMessage,
  response: ServerResponse,
  state: RequestState,
  url: URL,
  method: string,
): Promise<void> {
  if (method === "GET") {
    sendJson(response, 405, { error: "method_not_allowed" }, { Allow: "POST, DELETE" });
    return;
  }
  let initial: McpAuthState;
  try {
    initial = await resolveMcpAuth(options, request);
  } catch (error) {
    const appError = asAppError(error);
    if (appError.code === "AUTH_REQUIRED") {
      sendMcpAuthError(options, response, null, appError.message, true);
      return;
    }
    throw error;
  }
  if (method === "DELETE") {
    if (initial.agentSessionId) await options.sessions.revokeAgentSession(initial.agentSessionId);
    response.writeHead(204, mcpHeaders(initial.sessionToken));
    response.end();
    return;
  }

  let message: Record<string, unknown>;
  try {
    message = await readJson<Record<string, unknown>>(request);
  } catch {
    sendMcpError(response, null, -32700, "JSON 解析失败。", initial.sessionToken);
    return;
  }
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    sendMcpError(response, null, -32600, "无效的 JSON-RPC 请求。", initial.sessionToken);
    return;
  }
  const id = message.id ?? null;
  const methodName = message.method;
  if (typeof methodName !== "string") {
    sendMcpError(response, id, -32600, "缺少 method。", initial.sessionToken);
    return;
  }
  const isNotification = !Object.hasOwn(message, "id");

  let sessionToken = initial.sessionToken;
  let agentSessionId = initial.agentSessionId;
  let auth = initial.auth;

  if (methodName === "initialize") {
    if (!initial.viaBearer && !sessionToken) {
      if (url.searchParams.get("session") !== "1") {
        sendMcpAuthError(
          options,
          response,
          id,
          "需要 OAuth token 或 ?session=1。",
          false,
        );
        return;
      }
      const params = (message.params ?? {}) as Record<string, unknown>;
      const clientInfo = (params.clientInfo ?? {}) as Record<string, unknown>;
      const clientName =
        typeof clientInfo.name === "string" && clientInfo.name.length <= 100
          ? clientInfo.name
          : "unknown-agent";
      const created = await options.sessions.createEmptyAgentSession(clientName);
      sessionToken = created.token;
      agentSessionId = created.sessionId;
      auth = null;
    }
    const params = (message.params ?? {}) as Record<string, unknown>;
    const protocolVersion =
      typeof params.protocolVersion === "string"
        ? params.protocolVersion
        : "2025-06-18";
    sendJson(
      response,
      200,
      {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "nova-mcp", version: NOVA_VERSION },
        },
      },
      mcpHeaders(sessionToken),
    );
    return;
  }

  if (!auth && !agentSessionId) {
    sendMcpAuthError(options, response, id, "需要身份凭据。", false);
    return;
  }
  if (isNotification) {
    response.writeHead(202, mcpHeaders(sessionToken));
    response.end();
    return;
  }

  if (methodName === "ping") {
    sendJson(response, 200, { jsonrpc: "2.0", id, result: {} }, mcpHeaders(sessionToken));
    return;
  }
  if (methodName === "tools/list") {
    sendJson(
      response,
      200,
      { jsonrpc: "2.0", id, result: { tools: options.tools.list() } },
      mcpHeaders(sessionToken),
    );
    return;
  }
  if (methodName === "tools/call") {
    const params = (message.params ?? {}) as Record<string, unknown>;
    const name = params.name;
    if (typeof name !== "string") {
      sendMcpError(response, id, -32602, "缺少工具名。", sessionToken);
      return;
    }
    const args =
      params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};
    const toolContext: McpToolContext = {
      auth,
      agentSessionId,
    };
    try {
      const result = await options.tools.call(name, args, toolContext);
      sendJson(
        response,
        200,
        { jsonrpc: "2.0", id, result },
        mcpHeaders(sessionToken),
      );
    } catch (error) {
      if (error instanceof AppError && error.code === "INVALID_INPUT" && name.startsWith("unknown")) {
        sendMcpError(response, id, -32602, error.message, sessionToken);
        return;
      }
      sendJson(
        response,
        200,
        { jsonrpc: "2.0", id, result: toolError(error) },
        mcpHeaders(sessionToken),
      );
    }
    return;
  }

  sendMcpError(response, id, -32601, "不支持的方法。", sessionToken);
  void state;
}

async function handleManagedMcp(
  options: ServerOptions,
  request: IncomingMessage,
  response: ServerResponse,
  state: RequestState,
  url: URL,
  slug: string,
): Promise<void> {
  const clientSessionToken = headerValue(request, "mcp-session-id");
  let initial: McpAuthState;
  try {
    initial = await resolveMcpAuth(options, request);
  } catch (error) {
    if (statusForError(error) === 401) {
      setMcpAuthChallenge(options, response, true);
    }
    throw error;
  }
  if (!initial.auth) {
    setMcpAuthChallenge(options, response, false);
    throw new AppError("AUTH_REQUIRED", "需要 OAuth token 或已登录的 Agent 会话。");
  }
  try {
    await options.proxy.handle(request, response, {
      slug,
      auth: initial.auth,
      clientSessionToken,
      requestId: state.requestId,
    });
  } catch (error) {
    if (statusForError(error) === 401 && !response.headersSent) {
      setMcpAuthChallenge(options, response, true);
    }
    throw error;
  }
  void url;
}

function isOAuthPath(pathname: string): boolean {
  return (
    pathname === "/oauth/token" ||
    pathname === "/oauth/register" ||
    pathname.startsWith("/.well-known/oauth-")
  );
}

async function currentBrowser(
  options: ServerOptions,
  request: IncomingMessage,
): Promise<{ page: PageUser } | null> {
  const cookies = parseCookies(request.headers.cookie);
  const portal = options.portalCookie.decode(cookies[PORTAL_COOKIE]);
  if (!portal) return null;
  const user = await options.sessions.getUser(portal.userId);
  if (!user) return null;
  const active = await options.sessions.hasActiveSession(user.id);
  return { page: { user, njuSessionActive: active } };
}

function handleRouteError(
  options: ServerOptions,
  request: IncomingMessage,
  response: ServerResponse,
  state: RequestState,
  error: unknown,
): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const appError = asAppError(error);
  options.logger.error("request failed", {
    requestId: state.requestId,
    method: request.method,
    path: request.url?.split("?")[0],
    origin: request.headers.origin ?? null,
    secFetchSite: request.headers["sec-fetch-site"] ?? null,
    error,
  });
  const url = new URL(request.url ?? "/", options.config.publicBaseUrl);
  if (isOAuthPath(url.pathname)) {
    const failure = oauthError(error);
    sendJson(response, failure.status, failure.body, oauthCors());
    return;
  }
  const isApiPath =
    url.pathname.startsWith("/mcp") ||
    url.pathname.startsWith("/nju/") ||
    url.pathname.startsWith("/nova/");
  if (
    !isApiPath &&
    wantsHtml(request) &&
    (request.method === "GET" || request.method === "POST")
  ) {
    sendHtml(
      response,
      appError.status,
      renderErrorPage({
        status: appError.status,
        message: appError.expose ? appError.message : "服务器内部错误。",
      }),
    );
    return;
  }
  sendError(response, error, state.requestId);
}
