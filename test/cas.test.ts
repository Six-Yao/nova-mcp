import assert from "node:assert/strict";
import test from "node:test";
import { AppError } from "../src/core/api.js";
import { NjuCasClient } from "../src/auth/api.js";
import { createSilentLogger } from "../src/core/api.js";

const loginPage = `<!doctype html><html><body>
<script>var captchaSwitch = "0";</script>
<form method="post" id="qrLoginForm" action="/authserver/login">
  <input type="hidden" name="cllt" value="qrLogin">
  <input type="hidden" name="execution" value="qr-execution">
</form>
<form method="post" id="loginFromId" action="/authserver/login">
  <input type="hidden" name="cllt" value="fidoLogin">
  <input name="username" value="">
</form>
<form method="post" id="phoneFromId" action="/authserver/login">
  <input type="hidden" name="cllt" value="dynamicLogin">
</form>
<form class="loginFromClass" method="post" id="pwdFromId" action="/authserver/login">
  <input id="username" name="username" type="text" value="">
  <input id="password" name="passwordText" type="password" value="">
  <input id="saltPassword" name="password" type="hidden">
  <input type="hidden" id="_eventId" name="_eventId" value="submit">
  <input type="hidden" id="cllt" name="cllt" value="userNameLogin">
  <input type="hidden" id="dllt" name="dllt" value="generalLogin">
  <input type="hidden" id="lt" name="lt" value="">
  <input type="hidden" id="pwdEncryptSalt" value="0123456789abcdef">
  <input type="hidden" id="execution" name="execution" value="e1s1">
</form></body></html>`;

const successXml = `<cas:serviceResponse xmlns:cas="http://www.yale.edu/tp/cas">
<cas:authenticationSuccess>
  <cas:user>20250001</cas:user>
  <cas:attributes>
    <cas:affiliation><cas:value>student</cas:value></cas:affiliation>
    <cas:dept>软件学院</cas:dept>
  </cas:attributes>
</cas:authenticationSuccess></cas:serviceResponse>`;

function client(fetchImpl: typeof fetch, serviceUrl = "https://authserver.nju.edu.cn/authserver/a") {
  return new NjuCasClient({
    baseUrl: new URL("https://authserver.nju.edu.cn"),
    serviceUrl,
    timeoutMs: 1000,
    logger: createSilentLogger(),
    fetch: fetchImpl,
  });
}

function redirected(location: string, castgc = "TGT-abc"): Response {
  const headers = new Headers();
  headers.append("location", location);
  headers.append("set-cookie", `CASTGC=${castgc}; Path=/authserver; HttpOnly`);
  return new Response(null, { status: 302, headers });
}

test("CAS login uses the password form, mobile dllt and ticket validation", async () => {
  const calls: Array<{ url: URL; init?: RequestInit }> = [];
  const captured: { posted: URLSearchParams | null } = { posted: null };
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof URL ? input.toString() : input);
    calls.push({ url, init });
    const method = init?.method ?? "GET";
    if (url.pathname === "/authserver/login" && method === "GET") {
      return new Response(loginPage, {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    if (url.pathname === "/authserver/login" && method === "POST") {
      captured.posted = new URLSearchParams(String(init?.body));
      return redirected(
        "https://authserver.nju.edu.cn/authserver/a?ticket=ST-1",
      );
    }
    if (url.pathname === "/authserver/p3/serviceValidate") {
      assert.equal(url.searchParams.get("ticket"), "ST-1");
      assert.equal(
        url.searchParams.get("service"),
        "https://authserver.nju.edu.cn/authserver/a",
      );
      return new Response(successXml, { status: 200 });
    }
    throw new Error(`unexpected CAS request ${method} ${url}`);
  };

  const result = await client(fetchImpl).login("20250001", "secret-password");
  assert.equal(result.njuSub, "20250001");
  assert.equal(result.castgc, "TGT-abc");
  assert.deepEqual(result.identity.affiliation, ["student"]);
  assert.deepEqual(result.identity.dept, ["软件学院"]);

  const post = calls.find(
    (call) => call.init?.method === "POST" && call.url.pathname === "/authserver/login",
  );
  assert.ok(post);
  const posted = captured.posted as URLSearchParams | null;
  if (posted === null) throw new Error("expected POST body");
  assert.equal(posted.get("username"), "20250001");
  assert.equal(posted.get("dllt"), "mobileLogin");
  assert.equal(posted.get("cllt"), "userNameLogin");
  assert.equal(posted.get("execution"), "e1s1");
  assert.equal(posted.get("passwordText"), null);
  assert.notEqual(posted.get("password"), "secret-password");
  assert.equal(
    post.url.searchParams.get("service"),
    "https://authserver.nju.edu.cn/authserver/a",
  );
});

test("CAS login reuses an existing CASTGC from the login redirect", async () => {
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(input instanceof URL ? input.toString() : input);
    if (url.pathname === "/authserver/login") {
      return redirected(
        "https://authserver.nju.edu.cn/authserver/a?ticket=ST-pre",
      );
    }
    if (url.pathname === "/authserver/p3/serviceValidate") {
      assert.equal(url.searchParams.get("ticket"), "ST-pre");
      return new Response(successXml, { status: 200 });
    }
    throw new Error(`unexpected CAS request ${url}`);
  };

  const result = await client(fetchImpl).login("20250001", "secret-password");
  assert.equal(result.njuSub, "20250001");
  assert.equal(result.castgc, "TGT-abc");
});

test("CAS login accepts a client-side redirect after submit", async () => {
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof URL ? input.toString() : input);
    const method = init?.method ?? "GET";
    if (url.pathname === "/authserver/login" && method === "GET") {
      return new Response(loginPage, { status: 200 });
    }
    if (url.pathname === "/authserver/login" && method === "POST") {
      return new Response(
        `<html><script>window.location.href = "/authserver/a?ticket=ST-2";</script></html>`,
        {
          status: 200,
          headers: {
            "content-type": "text/html",
            "set-cookie": "CASTGC=TGT-abc; Path=/authserver; HttpOnly",
          },
        },
      );
    }
    if (url.pathname === "/authserver/p3/serviceValidate") {
      assert.equal(url.searchParams.get("ticket"), "ST-2");
      return new Response(successXml, { status: 200 });
    }
    throw new Error(`unexpected CAS request ${method} ${url}`);
  };

  const result = await client(fetchImpl).login("20250001", "secret-password");
  assert.equal(result.njuSub, "20250001");
  assert.equal(result.castgc, "TGT-abc");
});

test("CAS login falls back to CASTGC when no ticket is returned", async () => {
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof URL ? input.toString() : input);
    const method = init?.method ?? "GET";
    if (url.pathname === "/authserver/login" && method === "GET") {
      if (url.searchParams.has("ticket")) {
        throw new Error("login URL should not carry a ticket");
      }
      if (url.searchParams.get("service") && url.searchParams.has("castgc-retry")) {
        throw new Error("unexpected retry");
      }
      const cookie = new Headers(init?.headers).get("cookie");
      if (cookie?.includes("CASTGC=TGT-abc")) {
        return redirected(
          "https://authserver.nju.edu.cn/authserver/a?ticket=ST-3",
        );
      }
      return new Response(loginPage, { status: 200 });
    }
    if (url.pathname === "/authserver/login" && method === "POST") {
      return redirected("https://authserver.nju.edu.cn/authserver/a");
    }
    if (url.pathname === "/authserver/p3/serviceValidate") {
      assert.equal(url.searchParams.get("ticket"), "ST-3");
      return new Response(successXml, { status: 200 });
    }
    throw new Error(`unexpected CAS request ${method} ${url}`);
  };

  const result = await client(fetchImpl).login("20250001", "secret-password");
  assert.equal(result.njuSub, "20250001");
  assert.equal(result.castgc, "TGT-abc");
});

test("CAS login rejects invalid credentials without leaking them", async () => {
  const fetchImpl: typeof fetch = async (_input, init) => {
    if (init?.method === "POST") {
      return new Response(
        `<html><form id="pwdFromId"><input name="passwordText"></form><span id="showErrorTip">用户名或密码错误</span></html>`,
        { status: 200 },
      );
    }
    return new Response(loginPage, { status: 200 });
  };
  await assert.rejects(
    () => client(fetchImpl).login("20250001", "wrong"),
    (error: unknown) =>
      error instanceof AppError && error.code === "AUTH_REQUIRED",
  );
});

test("CAS check treats a login redirect as an inactive session", async () => {
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof URL ? input.toString() : input);
    assert.equal(url.pathname, "/authserver/login");
    assert.match(
      new Headers(init?.headers).get("cookie") ?? "",
      /CASTGC=TGT-abc/,
    );
    return new Response(null, {
      status: 302,
      headers: {
        location:
          "https://authserver.nju.edu.cn/authserver/login?service=https%3A%2F%2Fauthserver.nju.edu.cn%2Fauthserver%2Fa",
      },
    });
  };
  await assert.rejects(
    () => client(fetchImpl).check("TGT-abc"),
    (error: unknown) =>
      error instanceof AppError && error.code === "NO_ACTIVE_SESSION",
  );
});

test("CAS check follows a client-side redirect with a ticket", async () => {
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(input instanceof URL ? input.toString() : input);
    if (url.pathname === "/authserver/login") {
      return new Response(
        `<html><meta http-equiv="refresh" content="0;url=/authserver/a?ticket=ST-4"></html>`,
        { status: 200 },
      );
    }
    if (url.pathname === "/authserver/p3/serviceValidate") {
      assert.equal(url.searchParams.get("ticket"), "ST-4");
      return new Response(successXml, { status: 200 });
    }
    throw new Error(`unexpected CAS request ${url}`);
  };
  const result = await client(fetchImpl).check("TGT-abc");
  assert.equal(result.njuSub, "20250001");
});

test("CAS maps network failures to a stable upstream error", async () => {
  const cas = client(async () => {
    throw new TypeError("network down");
  });
  await assert.rejects(
    () => cas.check("TGT-abc"),
    (error: unknown) =>
      error instanceof AppError && error.code === "UPSTREAM_UNAVAILABLE",
  );
});

test("CAS does not treat a 5xx as a dead user session", async () => {
  const cas = client(async () => new Response("temporarily unavailable", { status: 503 }));
  await assert.rejects(
    () => cas.check("TGT-abc"),
    (error: unknown) =>
      error instanceof AppError && error.code === "UPSTREAM_UNAVAILABLE",
  );
});
