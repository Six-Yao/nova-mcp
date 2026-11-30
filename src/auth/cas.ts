import { AppError, encryptCasPassword, type Logger } from "../core/api.js";

export interface CasLoginResult {
  njuSub: string;
  identity: Record<string, string[]>;
  castgc: string;
  authTime: Date;
}

export interface CasClient {
  login(username: string, password: string): Promise<CasLoginResult>;
  check(castgc: string): Promise<CasLoginResult>;
}

export interface CasClientOptions {
  baseUrl: URL;
  serviceUrl: string;
  timeoutMs: number;
  logger: Logger;
  fetch?: typeof fetch;
}

class CookieJar {
  private readonly cookies = new Map<string, string>();

  absorb(headers: Headers): void {
    const values =
      typeof headers.getSetCookie === "function"
        ? headers.getSetCookie()
        : [headers.get("set-cookie")].filter((value): value is string => !!value);
    for (const value of values) {
      const first = value.split(";")[0]?.trim();
      if (!first) continue;
      const index = first.indexOf("=");
      if (index <= 0) continue;
      this.cookies.set(first.slice(0, index), first.slice(index + 1));
    }
  }

  header(): string {
    return [...this.cookies.entries()]
      .map(([name, value]) => `${name}=${value}`)
      .join("; ");
  }

  get(name: string): string | null {
    return this.cookies.get(name) ?? null;
  }
}

function decodeXml(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function firstMatch(source: string, pattern: RegExp): string | null {
  const match = pattern.exec(source);
  return match?.[1] ? decodeXml(match[1].trim()) : null;
}

function parseAttributes(xml: string): Record<string, string[]> {
  const attributes: Record<string, string[]> = {};
  const block =
    /<cas:attributes>([\s\S]*?)<\/cas:attributes>/i.exec(xml)?.[1] ?? "";
  for (const match of block.matchAll(/<cas:([A-Za-z0-9_.-]+)>([\s\S]*?)<\/cas:\1>/g)) {
    const name = match[1];
    const raw = match[2];
    if (!name || raw === undefined) continue;
    const normalized = name.replace(/^attr/i, "");
    if (!normalized) continue;
    const values = [...raw.matchAll(/<cas:value>([\s\S]*?)<\/cas:value>/g)]
      .map((entry) => decodeXml((entry[1] ?? "").trim()))
      .filter(Boolean);
    const list = values.length > 0 ? values : [decodeXml(raw.trim())].filter(Boolean);
    if (list.length > 0) {
      attributes[normalized] = [...new Set([...(attributes[normalized] ?? []), ...list])];
    }
  }
  return attributes;
}

function parseInputs(html: string): URLSearchParams {
  const inputs = new URLSearchParams();
  for (const tag of html.matchAll(/<input\b[^>]*>/gi)) {
    const source = tag[0];
    const name = /\bname\s*=\s*["']([^"']+)["']/i.exec(source)?.[1];
    if (!name) continue;
    const value = /\bvalue\s*=\s*["']([^"']*)["']/i.exec(source)?.[1] ?? "";
    inputs.set(name, decodeXml(value));
  }
  return inputs;
}

function extractFormAction(html: string, fallback: URL): URL {
  const action = /<form\b[^>]*\baction\s*=\s*["']([^"']+)["']/i.exec(html)?.[1];
  if (!action) return fallback;
  const url = new URL(decodeXml(action), fallback);
  if (url.origin !== fallback.origin) {
    throw new AppError("UPSTREAM_UNAVAILABLE", "统一身份认证返回了无效的登录地址。");
  }
  return url;
}

function extractTicket(location: string | null): string | null {
  if (!location) return null;
  try {
    const url = new URL(location, "https://invalid.local");
    return url.searchParams.get("ticket");
  } catch {
    return null;
  }
}

function isTransientStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export class NjuCasClient implements CasClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: CasClientOptions) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  private loginUrl(service = this.options.serviceUrl): URL {
    const url = new URL("/authserver/login", this.options.baseUrl);
    url.searchParams.set("service", service);
    return url;
  }

  private async request(
    url: URL,
    init: RequestInit & { jar?: CookieJar },
  ): Promise<Response> {
    const { jar, ...requestInit } = init;
    const headers = new Headers(requestInit.headers);
    if (jar) {
      const cookie = jar.header();
      if (cookie) headers.set("cookie", cookie);
    }
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        ...requestInit,
        headers,
        redirect: "manual",
        signal: AbortSignal.timeout(this.options.timeoutMs),
      });
    } catch (error) {
      throw new AppError(
        "UPSTREAM_UNAVAILABLE",
        "无法连接南京大学统一身份认证。",
        { cause: error },
      );
    }
    jar?.absorb(response.headers);
    return response;
  }

  private async validateTicket(
    ticket: string,
    castgc: string,
    authTime: Date,
  ): Promise<CasLoginResult> {
    const url = new URL("/authserver/serviceValidate", this.options.baseUrl);
    url.searchParams.set("service", this.options.serviceUrl);
    url.searchParams.set("ticket", ticket);
    const response = await this.request(url, { method: "GET" });
    if (isTransientStatus(response.status)) {
      throw new AppError("UPSTREAM_UNAVAILABLE", "南京大学登录服务暂时不可用。");
    }
    if (!response.ok) {
      throw new AppError("AUTH_REQUIRED", "南京大学登录验证失败。");
    }
    const xml = await response.text();
    if (!/<cas:authenticationSuccess>/i.test(xml)) {
      throw new AppError("AUTH_REQUIRED", "南京大学登录验证失败。");
    }
    const njuSub = firstMatch(xml, /<cas:user>([\s\S]*?)<\/cas:user>/i);
    if (!njuSub) {
      throw new AppError("AUTH_REQUIRED", "统一身份认证未返回用户标识。");
    }
    return {
      njuSub,
      identity: parseAttributes(xml),
      castgc,
      authTime,
    };
  }

  async login(username: string, password: string): Promise<CasLoginResult> {
    const jar = new CookieJar();
    const loginUrl = this.loginUrl();
    const page = await this.request(loginUrl, { method: "GET", jar });
    if (!page.ok) {
      throw new AppError("UPSTREAM_UNAVAILABLE", "无法连接南京大学统一身份认证。");
    }
    const html = await page.text();
    const fields = parseInputs(html);
    const salt = fields.get("pwdDefaultEncryptSalt");
    fields.set("username", username);
    fields.set("password", salt ? encryptCasPassword(password, salt) : password);
    fields.set("dllt", fields.get("dllt") || "mobileLogin");
    fields.set("_eventId", fields.get("_eventId") || "submit");
    fields.set("rmShown", fields.get("rmShown") || "1");

    const action = extractFormAction(html, loginUrl);
    const response = await this.request(action, {
      method: "POST",
      jar,
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        referer: loginUrl.toString(),
      },
      body: fields.toString(),
    });

    if (isTransientStatus(response.status)) {
      throw new AppError("UPSTREAM_UNAVAILABLE", "南京大学登录服务暂时不可用。");
    }
    const castgc = jar.get("CASTGC");
    const ticket = extractTicket(response.headers.get("location"));
    if (ticket && castgc) {
      return this.validateTicket(ticket, castgc, new Date());
    }
    if (response.status === 200) {
      const error = firstMatch(
        await response.text(),
        /id=["']msg["'][^>]*>([\s\S]*?)<\//i,
      );
      this.options.logger.warn("CAS login rejected", {
        reason: error ? "credentials" : "unexpected_page",
      });
      throw new AppError("AUTH_REQUIRED", "学号或密码不正确，或统一身份认证要求额外验证。");
    }
    this.options.logger.warn("CAS login did not yield a ticket", {
      status: response.status,
    });
    throw new AppError("AUTH_REQUIRED", "南京大学登录失败。");
  }

  async check(castgc: string): Promise<CasLoginResult> {
    const response = await this.request(this.loginUrl(), {
      method: "GET",
      headers: { cookie: `CASTGC=${castgc}` },
    });
    if (isTransientStatus(response.status)) {
      throw new AppError("UPSTREAM_UNAVAILABLE", "南京大学登录服务暂时不可用。");
    }
    const ticket = extractTicket(response.headers.get("location"));
    if (!ticket) {
      throw new AppError("NO_ACTIVE_SESSION", "南京大学会话已失效。");
    }
    return this.validateTicket(ticket, castgc, new Date());
  }
}
