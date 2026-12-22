import {
  AppError,
  encryptCasPassword,
  validateBrowserServiceUrl,
  type Logger,
} from "../core/api.js";
import {
  extractCasMessage,
  extractRedirect,
  extractTicket,
  hasLoginForm,
  parseLoginPage,
  parseTicketResponse,
} from "./casPage.js";
import { CookieJar } from "./cookieJar.js";
import { CAS_USER_AGENT, solveSliderCaptcha } from "./slider.js";

export interface CasLoginResult {
  njuSub: string;
  identity: Record<string, string[]>;
  castgc: string;
  authTime: Date;
}

export interface CasClient {
  login(username: string, password: string): Promise<CasLoginResult>;
  check(castgc: string): Promise<CasLoginResult>;
  issueServiceTicket(
    castgc: string,
    serviceUrl: string,
  ): Promise<{ loginUrl: string }>;
}

export interface CasClientOptions {
  baseUrl: URL;
  serviceUrl: string;
  timeoutMs: number;
  logger: Logger;
  fetch?: typeof fetch;
  dllt?: "mobileLogin" | "generalLogin";
}

interface FollowResult {
  response: Response;
  url: URL;
}

type CastgcValidation =
  | {
      status: "valid";
      ticket: string;
      httpStatus: number;
      location: string;
    }
  | {
      status: "invalid";
      httpStatus: number;
      reason: string;
      message: string;
    }
  | {
      status: "unknown";
      httpStatus: number;
      reason: string;
      message: string;
    };

const CAS_CONTEXT = "/authserver";
const MAX_BODY_BYTES = 512 * 1024;
const MAX_REDIRECTS = 3;

function isRedirect(status: number): boolean {
  return (
    status === 301 ||
    status === 302 ||
    status === 303 ||
    status === 307 ||
    status === 308
  );
}

function appendServiceTicket(serviceUrl: string, ticket: string): string {
  const separator = !serviceUrl.includes("?")
    ? "?"
    : serviceUrl.endsWith("?") || serviceUrl.endsWith("&")
      ? ""
      : "&";
  return `${serviceUrl}${separator}ticket=${encodeURIComponent(ticket)}`;
}

/**
 * CAS/proxy statuses that mean "try later", not "the credential is invalid".
 */
function isTransientStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function isCasPath(url: URL): boolean {
  return (
    url.pathname === CAS_CONTEXT ||
    url.pathname.startsWith(`${CAS_CONTEXT}/`)
  );
}

function transientError(operation: string, status: number): AppError {
  return new AppError(
    "UPSTREAM_UNAVAILABLE",
    "南京大学登录服务暂时不可用。",
    { details: { operation, status } },
  );
}

/**
 * Server-side NJU CAS client. Every request uses `redirect: "manual"` so the
 * caller can observe the 302 that carries `Set-Cookie: CASTGC` and the service
 * ticket; automatic redirect following would erase both.
 */
export class NjuCasClient implements CasClient {
  private readonly fetchImpl: typeof fetch;
  private readonly dllt: "mobileLogin" | "generalLogin";

  constructor(private readonly options: CasClientOptions) {
    this.fetchImpl = options.fetch ?? fetch;
    this.dllt = options.dllt ?? "mobileLogin";
  }

  private loginUrl(service = this.options.serviceUrl): URL {
    const url = new URL(`${CAS_CONTEXT}/login`, this.options.baseUrl);
    url.searchParams.set("service", service);
    return url;
  }

  async login(username: string, password: string): Promise<CasLoginResult> {
    const service = this.options.serviceUrl;
    const loginPageUrl = this.loginUrl(service);
    const jar = new CookieJar();
    const followed = await this.getFollowingRedirects(loginPageUrl, jar);
    const pageUrl = followed.url;

    const preTicket =
      extractTicket(pageUrl.href) ??
      extractTicket(
        this.resolveLocation(
          followed.response.headers.get("location"),
          pageUrl,
        ),
      );
    if (isRedirect(followed.response.status) && preTicket) {
      const castgc = jar.get("CASTGC", pageUrl.href);
      if (castgc) {
        const identity = await this.validateTicketIdentity(preTicket, service);
        return {
          ...identity,
          castgc,
          authTime: new Date(),
        };
      }
    }

    if (followed.response.status >= 500) {
      await followed.response.body?.cancel().catch(() => undefined);
      throw transientError("login page", followed.response.status);
    }
    if (followed.response.status !== 200) {
      await followed.response.body?.cancel().catch(() => undefined);
      throw new AppError(
        "UPSTREAM_UNAVAILABLE",
        "南京大学登录服务返回了意外响应。",
        { details: { status: followed.response.status } },
      );
    }

    const html = await this.readBody(followed.response);
    const page = parseLoginPage(html, pageUrl.href);
    if (!page.hasPasswordForm) {
      const castgc = jar.get("CASTGC", pageUrl.href);
      if (castgc) {
        const identity = await this.identify(castgc, service);
        return { ...identity, castgc, authTime: new Date() };
      }
      throw new AppError(
        "AUTH_REQUIRED",
        page.message ?? "南京大学登录页未返回密码表单，请管理员检查 CAS service。",
      );
    }
    if (!page.salt) {
      throw new AppError(
        "UPSTREAM_UNAVAILABLE",
        "统一身份认证页面缺少密码加密参数。",
      );
    }
    if (Buffer.byteLength(page.salt, "utf8") !== 16) {
      throw new AppError(
        "UPSTREAM_UNAVAILABLE",
        "统一身份认证页面返回了无效的密码加密参数。",
      );
    }
    if (!page.execution) {
      throw new AppError(
        "UPSTREAM_UNAVAILABLE",
        "统一身份认证页面缺少 execution 参数。",
      );
    }

    const fields: Record<string, string> = { ...page.fields };
    delete fields.passwordText;
    delete fields.rememberMe;
    delete fields.captcha;

    fields.username = username;
    fields.password = encryptCasPassword(password, page.salt);
    fields._eventId = "submit";
    fields.cllt = "userNameLogin";
    fields.dllt = this.dllt;
    fields.lt = fields.lt ?? "";
    fields.execution = page.execution;

    // Never transmit the plaintext password in a second form field. Only
    // password-like names are considered: a username can legitimately equal
    // the password, and deleting it would silently break the login.
    for (const [name, value] of Object.entries(fields)) {
      if (name === "password") continue;
      if (
        /^(?:passwordText|plainPassword|passwordPlain|pwdPlain|password_plain)$/i.test(
          name,
        )
      ) {
        delete fields[name];
        continue;
      }
      if (/(?:password|passwd|pwd)/i.test(name) && value === password) {
        delete fields[name];
      }
    }

    if (page.captchaSwitch && page.captchaSwitch !== "0") {
      await solveSliderCaptcha(jar, {
        baseUrl: this.options.baseUrl,
        timeoutMs: this.options.timeoutMs,
        fetchImpl: this.fetchImpl,
        logger: this.options.logger,
      });
    }

    const action = new URL(page.action, pageUrl);
    if (action.origin !== this.options.baseUrl.origin) {
      throw new AppError(
        "UPSTREAM_UNAVAILABLE",
        "统一身份认证返回了无效的登录地址。",
      );
    }
    if (!action.searchParams.has("service")) {
      action.searchParams.set("service", service);
    }

    const response = await this.request(
      action,
      {
        method: "POST",
        body: new URLSearchParams(fields).toString(),
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept:
            "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
          "cache-control": "no-cache",
          origin: this.options.baseUrl.origin,
          referer: pageUrl.href,
        },
      },
      jar,
    );

    const responseBody = await this.readBody(response);
    const location = this.resolveLocation(
      response.headers.get("location"),
      action,
    );
    const castgc = jar.get("CASTGC", action.href);
    const casMessage = extractCasMessage(responseBody);

    if (isTransientStatus(response.status)) {
      throw transientError("login", response.status);
    }

    if (castgc && (isRedirect(response.status) || response.status === 200)) {
      const ticket =
        extractTicket(location) ??
        extractTicket(extractRedirect(responseBody, action.href));
      // A password form with no ticket means the sign-in did not complete,
      // even if CAS set a cookie (for example a stale or partial session).
      if (!ticket && hasLoginForm(responseBody)) {
        this.options.logger.warn("CAS login rejected", {
          reason: "password_form",
        });
        throw new AppError(
          "AUTH_REQUIRED",
          casMessage ??
            "南京大学 CAS 未完成登录，请检查学号、密码或账号状态后重试。",
        );
      }
      const identity = ticket
        ? await this.validateTicketIdentity(ticket, service)
        : await this.identify(castgc, service);
      return { ...identity, castgc, authTime: new Date() };
    }

    this.options.logger.warn("CAS login did not yield a session", {
      status: response.status,
    });
    throw new AppError(
      "AUTH_REQUIRED",
      casMessage ??
        "南京大学 CAS 未完成登录，请检查学号、密码或账号状态后重试。",
    );
  }

  async check(castgc: string): Promise<CasLoginResult> {
    const service = this.options.serviceUrl;
    const validation = await this.validateCastgc(castgc, service);
    if (validation.status === "invalid") {
      throw new AppError("NO_ACTIVE_SESSION", "南京大学会话已失效。", {
        details: {
          reason: validation.reason,
          status: validation.httpStatus,
        },
      });
    }
    if (validation.status === "unknown") {
      throw new AppError(
        "UPSTREAM_UNAVAILABLE",
        "无法确认南京大学会话状态。",
        {
          details: {
            reason: validation.reason,
            status: validation.httpStatus,
          },
        },
      );
    }
    const identity = await this.validateTicketIdentity(
      validation.ticket,
      service,
    );
    return { ...identity, castgc, authTime: new Date() };
  }

  async issueServiceTicket(
    castgc: string,
    serviceUrl: string,
  ): Promise<{ loginUrl: string }> {
    validateBrowserServiceUrl(serviceUrl);
    const validation = await this.validateCastgc(castgc, serviceUrl);
    if (validation.status === "invalid") {
      throw new AppError("NO_ACTIVE_SESSION", "南京大学会话已失效。", {
        details: {
          reason: validation.reason,
          status: validation.httpStatus,
        },
      });
    }
    if (validation.status === "unknown") {
      throw new AppError(
        "UPSTREAM_UNAVAILABLE",
        "无法确认南京大学会话状态。",
        {
          details: {
            reason: validation.reason,
            status: validation.httpStatus,
          },
        },
      );
    }
    return {
      loginUrl: appendServiceTicket(serviceUrl, validation.ticket),
    };
  }

  private async identify(
    castgc: string,
    service: string,
  ): Promise<{ njuSub: string; identity: Record<string, string[]> }> {
    const validation = await this.validateCastgc(castgc, service);
    if (validation.status === "invalid") {
      throw new AppError("AUTH_REQUIRED", "南京大学会话已失效，请重新登录。");
    }
    if (validation.status === "unknown") {
      throw new AppError("UPSTREAM_UNAVAILABLE", "无法确认南京大学会话状态。");
    }
    return this.validateTicketIdentity(validation.ticket, service);
  }

  private async validateTicketIdentity(
    ticket: string,
    service: string,
  ): Promise<{ njuSub: string; identity: Record<string, string[]> }> {
    const url = new URL(`${CAS_CONTEXT}/p3/serviceValidate`, this.options.baseUrl);
    url.searchParams.set("service", service);
    url.searchParams.set("ticket", ticket);

    const response = await this.request(url, {
      method: "GET",
      headers: { accept: "application/xml,text/xml;q=0.9,*/*;q=0.1" },
    });
    if (isTransientStatus(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      throw transientError("ticket validation", response.status);
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      throw new AppError(
        "UPSTREAM_UNAVAILABLE",
        "南京大学登录验证服务返回了意外响应。",
        { details: { status: response.status } },
      );
    }

    const xml = await this.readBody(response);
    const parsed = parseTicketResponse(xml);
    if (parsed.status !== "valid" || !parsed.username) {
      throw new AppError("AUTH_REQUIRED", "南京大学登录验证失败。");
    }
    return {
      njuSub: parsed.username,
      identity: parsed.attributes,
    };
  }

  private async validateCastgc(
    castgc: string,
    service: string,
  ): Promise<CastgcValidation> {
    const loginUrl = this.loginUrl(service);
    const jar = new CookieJar();
    jar.set({
      name: "CASTGC",
      value: castgc,
      domain: this.options.baseUrl.hostname,
      path: CAS_CONTEXT,
      secure: this.options.baseUrl.protocol === "https:",
      httpOnly: true,
      expiresAt: null,
    });

    const response = await this.request(
      loginUrl,
      { method: "GET", headers: { "cache-control": "no-cache" } },
      jar,
    );
    const cleared = !jar.has("CASTGC", loginUrl.href);
    const location = this.resolveLocation(
      response.headers.get("location"),
      loginUrl,
    );

    if (isRedirect(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      const ticket = extractTicket(location);
      if (ticket) {
        return {
          status: "valid",
          httpStatus: response.status,
          ticket,
          location: location ?? "",
        };
      }
      if (
        location &&
        new URL(location).pathname.startsWith(`${CAS_CONTEXT}/login`)
      ) {
        return {
          status: "invalid",
          httpStatus: response.status,
          reason: "redirect_loop",
          message:
            "CAS redirected back to the login page instead of issuing a service ticket.",
        };
      }
      return {
        status: "unknown",
        httpStatus: response.status,
        reason: "redirect_without_ticket",
        message: "CAS redirected without a service ticket.",
      };
    }

    if (isTransientStatus(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      throw transientError("CASTGC validation", response.status);
    }

    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => undefined);
      return {
        status: "invalid",
        httpStatus: response.status,
        reason: "http_error",
        message: `CAS rejected the CASTGC with HTTP ${response.status}.`,
      };
    }

    const html = await this.readBody(response);
    const casMessage = extractCasMessage(html);
    if (response.status === 200) {
      // Some CAS deployments complete the flow with an HTML page that performs
      // a client-side redirect instead of a 302. The ticket is just as valid.
      const redirect = extractRedirect(html, loginUrl.href);
      const ticket = extractTicket(redirect);
      if (ticket) {
        return {
          status: "valid",
          httpStatus: response.status,
          ticket,
          location: redirect ?? "",
        };
      }
    }
    if (response.status === 200 && hasLoginForm(html)) {
      return {
        status: "invalid",
        httpStatus: response.status,
        reason: cleared ? "cookie_cleared" : "login_form",
        message:
          casMessage ??
          "CAS replaced the CASTGC with the login page, so the session is no longer valid.",
      };
    }
    if (response.status === 200) {
      return {
        status: "invalid",
        httpStatus: response.status,
        reason: "unexpected_page",
        message:
          casMessage ??
          "CAS returned a page without a ticket or a password form.",
      };
    }

    return {
      status: "unknown",
      httpStatus: response.status,
      reason: "unexpected_response",
      message: `CAS validation returned an unexpected HTTP ${response.status} response.`,
    };
  }

  private async getFollowingRedirects(
    start: URL,
    jar: CookieJar,
  ): Promise<FollowResult> {
    let current = start;
    let response: Response | undefined;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      response = await this.request(
        current,
        { method: "GET", headers: { "cache-control": "no-cache" } },
        jar,
      );
      if (!isRedirect(response.status)) return { response, url: current };

      const location = this.resolveLocation(
        response.headers.get("location"),
        current,
      );
      if (!location) return { response, url: current };
      const next = new URL(location);
      if (
        next.origin !== this.options.baseUrl.origin ||
        !isCasPath(next) ||
        extractTicket(next.href)
      ) {
        return { response, url: current };
      }
      await response.body?.cancel().catch(() => undefined);
      current = next;
    }
    await response?.body?.cancel().catch(() => undefined);
    throw new AppError(
      "UPSTREAM_UNAVAILABLE",
      "南京大学登录页重定向次数过多。",
    );
  }

  private async request(
    url: URL,
    init: RequestInit = {},
    jar?: CookieJar,
  ): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("user-agent", CAS_USER_AGENT);
    headers.set("accept-language", "zh-CN,zh;q=0.9,en;q=0.8");
    if (!headers.has("accept")) {
      headers.set(
        "accept",
        "text/html,application/xhtml+xml,*/*;q=0.8",
      );
    }
    if (jar) {
      const cookie = jar.headerFor(url.href);
      if (cookie) headers.set("cookie", cookie);
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        ...init,
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
    } catch (error) {
      throw new AppError(
        "UPSTREAM_UNAVAILABLE",
        "无法连接南京大学统一身份认证。",
        { cause: error, details: { path: url.pathname } },
      );
    }

    jar?.addFromResponse(response.headers, url.href);
    this.options.logger.debug("cas request", {
      method: init.method ?? "GET",
      path: url.pathname,
      status: response.status,
    });
    return response;
  }

  private async readBody(response: Response): Promise<string> {
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      throw new AppError(
        "UPSTREAM_UNAVAILABLE",
        "统一身份认证返回的数据过大。",
      );
    }
    if (!response.body) return "";

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > MAX_BODY_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new AppError(
            "UPSTREAM_UNAVAILABLE",
            "统一身份认证返回的数据过大。",
          );
        }
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(
        "UPSTREAM_UNAVAILABLE",
        "读取南京大学统一身份认证响应失败。",
        { cause: error },
      );
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  private resolveLocation(
    location: string | null,
    base: URL,
  ): string | undefined {
    if (!location) return undefined;
    try {
      return new URL(location, base).href;
    } catch {
      return undefined;
    }
  }
}
