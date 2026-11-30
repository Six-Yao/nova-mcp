import {
  AppError,
  decryptSecret,
  type KeyRing,
  type NjuSessionAccess,
  type NjuSessionHandle,
} from "../core/api.js";
import type { Store } from "../persistence/api.js";
import { CookieJar } from "./cookieJar.js";

export interface AuthenticatedSessionAccessOptions {
  store: Store;
  keyRing: KeyRing;
  timeoutMs: number;
  casBaseUrl: URL;
  fetch?: typeof fetch;
}

const MAX_REDIRECTS = 5;

function isRedirect(status: number): boolean {
  return (
    status === 301 ||
    status === 302 ||
    status === 303 ||
    status === 307 ||
    status === 308
  );
}

function originOf(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("session origin must use http or https");
  }
  return url.origin;
}

export class AuthenticatedSessionAccess implements NjuSessionAccess {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: AuthenticatedSessionAccessOptions) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  async hasActive(userId: string): Promise<boolean> {
    try {
      await this.options.store.requireActiveNjuSession(userId);
      return true;
    } catch (error) {
      if (error instanceof AppError && error.code === "NO_ACTIVE_SESSION") {
        return false;
      }
      throw error;
    }
  }

  async withSession<T>(
    userId: string,
    allowedOrigins: readonly string[],
    run: (handle: NjuSessionHandle) => Promise<T>,
  ): Promise<T> {
    const session = await this.options.store.requireActiveNjuSession(userId);
    let castgc: string;
    try {
      castgc = decryptSecret(
        this.options.keyRing.castgc,
        session.castgcEnvelope,
        session.id,
      );
    } catch {
      await this.options.store.expireNjuSession(session.id, new Date());
      throw new AppError("NO_ACTIVE_SESSION", "南京大学会话无法恢复。");
    }
    const casOrigin = this.options.casBaseUrl.origin;
    const allowed = new Set(allowedOrigins.map(originOf));
    allowed.add(casOrigin);
    const jar = new CookieJar();
    jar.set({
      name: "CASTGC",
      value: castgc,
      domain: this.options.casBaseUrl.hostname,
      path: "/",
      secure: this.options.casBaseUrl.protocol === "https:",
      httpOnly: true,
      expiresAt: null,
    });
    try {
      return await run({
        fetch: (input, init) =>
          this.followRedirects(input, init, jar, allowed, casOrigin),
      });
    } catch (error) {
      if (error instanceof AppError && error.code === "NO_ACTIVE_SESSION") {
        await this.options.store
          .expireNjuSession(session.id, new Date())
          .catch(() => undefined);
      }
      throw error;
    }
  }

  private async followRedirects(
    input: string | URL,
    init: RequestInit | undefined,
    jar: CookieJar,
    allowed: ReadonlySet<string>,
    casOrigin: string,
  ): Promise<Response> {
    let url = new URL(input instanceof URL ? input.toString() : input);
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new AppError("UPSTREAM_UNAVAILABLE", "适配器地址协议不受支持。");
    }
    if (!allowed.has(url.origin)) {
      throw new AppError("UPSTREAM_UNAVAILABLE", "适配器地址不在允许范围内。");
    }
    const callerHeaders = new Headers(init?.headers);
    if (callerHeaders.has("authorization") || callerHeaders.has("cookie")) {
      throw new AppError("UPSTREAM_UNAVAILABLE", "适配器不能覆盖会话凭据。");
    }

    let method = (init?.method ?? "GET").toUpperCase();
    let body = init?.body;
    const headers = new Headers(init?.headers);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const hopHeaders = new Headers(headers);
      const cookie = jar.headerFor(url.href);
      if (cookie) hopHeaders.set("cookie", cookie);

      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          ...init,
          method,
          body,
          headers: hopHeaders,
          redirect: "manual",
          signal: init?.signal ?? AbortSignal.timeout(this.options.timeoutMs),
        });
      } catch (error) {
        throw new AppError("UPSTREAM_UNAVAILABLE", "上游数据源不可达。", {
          cause: error,
        });
      }
      jar.addFromResponse(response.headers, url.href);

      if (!isRedirect(response.status)) {
        if (
          response.status === 200 &&
          url.origin === casOrigin &&
          url.pathname.startsWith("/authserver/login")
        ) {
          await response.body?.cancel().catch(() => undefined);
          throw new AppError("NO_ACTIVE_SESSION", "南京大学会话已失效。");
        }
        return response;
      }

      const location = response.headers.get("location");
      if (!location) return response;
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        await response.body?.cancel().catch(() => undefined);
        throw new AppError("UPSTREAM_UNAVAILABLE", "上游数据源返回了无效重定向。");
      }
      if (!allowed.has(next.origin)) {
        await response.body?.cancel().catch(() => undefined);
        throw new AppError("UPSTREAM_UNAVAILABLE", "上游数据源重定向到未授权地址。");
      }
      await response.body?.cancel().catch(() => undefined);
      if (
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) &&
          method !== "GET" &&
          method !== "HEAD")
      ) {
        method = "GET";
        body = undefined;
        headers.delete("content-type");
      }
      url = next;
    }
    throw new AppError("UPSTREAM_UNAVAILABLE", "上游数据源重定向次数过多。");
  }
}
