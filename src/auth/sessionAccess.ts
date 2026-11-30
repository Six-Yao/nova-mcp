import {
  AppError,
  decryptSecret,
  type KeyRing,
  type NjuSessionAccess,
  type NjuSessionHandle,
} from "../core/api.js";
import type { Store } from "../persistence/api.js";

export interface AuthenticatedSessionAccessOptions {
  store: Store;
  keyRing: KeyRing;
  timeoutMs: number;
}

export class AuthenticatedSessionAccess implements NjuSessionAccess {
  constructor(private readonly options: AuthenticatedSessionAccessOptions) {}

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
    allowedOrigin: string,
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
    return run({
      fetch: async (input, init) => {
        const url = new URL(input instanceof URL ? input.toString() : input);
        if (url.origin !== allowedOrigin) {
          throw new AppError("UPSTREAM_UNAVAILABLE", "适配器地址不在允许范围内。");
        }
        if (url.protocol !== "https:" && url.protocol !== "http:") {
          throw new AppError("UPSTREAM_UNAVAILABLE", "适配器地址协议不受支持。");
        }
        const headers = new Headers(init?.headers);
        if (headers.has("authorization") || headers.has("cookie")) {
          throw new AppError("UPSTREAM_UNAVAILABLE", "适配器不能覆盖会话凭据。");
        }
        headers.set("cookie", `CASTGC=${castgc}`);
        const response = await fetch(url, {
          ...init,
          headers,
          redirect: "manual",
          signal: init?.signal ?? AbortSignal.timeout(this.options.timeoutMs),
        });
        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel();
          throw new AppError("UPSTREAM_UNAVAILABLE", "上游数据源返回了重定向。");
        }
        return response;
      },
    });
  }
}
