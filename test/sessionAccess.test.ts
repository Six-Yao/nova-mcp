import assert from "node:assert/strict";
import test from "node:test";
import {
  AppError,
  createKeyRing,
  encryptSecret,
  type StoredNjuSession,
} from "../src/core/api.js";
import { AuthenticatedSessionAccess } from "../src/auth/api.js";
import type { Store } from "../src/persistence/api.js";
import { njuSession } from "./helpers.js";

const keyRing = createKeyRing(Buffer.alloc(32, 9));
const casBaseUrl = new URL("https://authserver.nju.edu.cn");
const ehallBaseUrl = new URL("https://ehallapp.nju.edu.cn");

function storedSession(): StoredNjuSession {
  return {
    ...njuSession,
    castgcEnvelope: encryptSecret(keyRing.castgc, "TGT-session", njuSession.id),
  };
}

function access(fetchImpl: typeof fetch): AuthenticatedSessionAccess {
  const store = {
    requireActiveNjuSession: async () => storedSession(),
    expireNjuSession: async () => undefined,
  } as unknown as Store;
  return new AuthenticatedSessionAccess({
    store,
    keyRing,
    timeoutMs: 1000,
    casBaseUrl,
    fetch: fetchImpl,
  });
}

test("session access follows CAS and ehall redirects with scoped cookies", async () => {
  const calls: Array<{ url: URL; cookie: string | null }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input.toString());
    const headers = new Headers(init?.headers);
    calls.push({ url, cookie: headers.get("cookie") });

    if (url.origin === ehallBaseUrl.origin && !url.searchParams.has("ticket")) {
      if ((headers.get("cookie") ?? "").includes("MOD_AUTH_CAS=ehall-session")) {
        return new Response("ok", { status: 200 });
      }
      return new Response(null, {
        status: 302,
        headers: {
          location:
            "https://authserver.nju.edu.cn/authserver/login?service=https%3A%2F%2Fehallapp.nju.edu.cn%2Fjwapp",
        },
      });
    }
    if (url.origin === casBaseUrl.origin) {
      assert.match(headers.get("cookie") ?? "", /CASTGC=TGT-session/);
      return new Response(null, {
        status: 302,
        headers: {
          location:
            "https://ehallapp.nju.edu.cn/jwapp/sys/wdkb/*default/index.do?ticket=ST-1",
        },
      });
    }
    assert.equal(headers.get("cookie"), null);
    return new Response(null, {
      status: 302,
      headers: {
        location:
          "https://ehallapp.nju.edu.cn/jwapp/sys/wdkb/*default/index.do",
        "set-cookie": "MOD_AUTH_CAS=ehall-session; Path=/; HttpOnly",
      },
    });
  };

  const body = await access(fetchImpl).withSession(
    njuSession.userId,
    [ehallBaseUrl.origin],
    async (handle) =>
      (await handle.fetch(
        "https://ehallapp.nju.edu.cn/jwapp/sys/wdkb/*default/index.do",
      )).text(),
  );
  assert.equal(body, "ok");
  assert.equal(calls.length, 4);
  assert.equal(calls[0]?.cookie, null);
  assert.match(calls[1]?.cookie ?? "", /CASTGC=TGT-session/);
  assert.equal(calls[2]?.cookie, null);
  assert.match(calls[3]?.cookie ?? "", /MOD_AUTH_CAS=ehall-session/);
});

test("session access rejects redirects outside configured origins", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(null, {
      status: 302,
      headers: { location: "https://evil.example/collect" },
    });

  await assert.rejects(
    () =>
      access(fetchImpl).withSession(
        njuSession.userId,
        [ehallBaseUrl.origin],
        async (handle) => {
          await handle.fetch(
            "https://ehallapp.nju.edu.cn/jwapp/sys/wdkb/*default/index.do",
          );
        },
      ),
    (error: unknown) =>
      error instanceof AppError && error.code === "UPSTREAM_UNAVAILABLE",
  );
});

test("session access does not accept caller credentials", async () => {
  const fetchImpl: typeof fetch = async () => new Response("unexpected");
  await assert.rejects(
    () =>
      access(fetchImpl).withSession(
        njuSession.userId,
        [ehallBaseUrl.origin],
        async (handle) => {
          await handle.fetch(
            "https://ehallapp.nju.edu.cn/jwapp/sys/wdkb/*default/index.do",
            { headers: { cookie: "CASTGC=caller" } },
          );
        },
      ),
    (error: unknown) =>
      error instanceof AppError && error.code === "UPSTREAM_UNAVAILABLE",
  );
});

test("session access expires a session that falls back to the CAS login page", async () => {
  const expired: string[] = [];
  const store = {
    requireActiveNjuSession: async () => storedSession(),
    expireNjuSession: async (id: string) => {
      expired.push(id);
    },
  } as unknown as Store;
  const access = new AuthenticatedSessionAccess({
    store,
    keyRing,
    timeoutMs: 1000,
    casBaseUrl,
    fetch: async (input) => {
      const url = new URL(input.toString());
      if (url.origin === ehallBaseUrl.origin) {
        return new Response(null, {
          status: 302,
          headers: {
            location:
              "https://authserver.nju.edu.cn/authserver/login?service=https%3A%2F%2Fehallapp.nju.edu.cn%2Fjwapp",
          },
        });
      }
      return new Response("<form id=\"pwdFromId\"></form>", { status: 200 });
    },
  });

  await assert.rejects(
    () =>
      access.withSession(njuSession.userId, [ehallBaseUrl.origin], async (handle) => {
        await handle.fetch(
          "https://ehallapp.nju.edu.cn/jwapp/sys/wdkb/*default/index.do",
        );
      }),
    (error: unknown) =>
      error instanceof AppError && error.code === "NO_ACTIVE_SESSION",
  );
  assert.deepEqual(expired, [njuSession.id]);
});
