import assert from "node:assert/strict";
import test from "node:test";
import { AppError } from "../src/core/api.js";
import { NjuCasClient } from "../src/auth/api.js";
import { createSilentLogger } from "../src/core/api.js";

const loginPage = `<!doctype html><html><body>
<form id="casLoginForm" action="/authserver/login?service=https%3A%2F%2Fnova.example%2Fauth%2Fcas%2Fcallback" method="post">
  <input name="lt" value="LT-1" type="hidden">
  <input name="execution" value="e1s1" type="hidden">
  <input name="pwdDefaultEncryptSalt" value="0123456789abcdef" type="hidden">
  <input name="dllt" value="" type="hidden">
</form></body></html>`;

const successXml = `<cas:serviceResponse xmlns:cas="http://www.yale.edu/tp/cas">
<cas:authenticationSuccess>
  <cas:user>20250001</cas:user>
  <cas:attributes>
    <cas:affiliation><cas:value>student</cas:value></cas:affiliation>
    <cas:dept>软件学院</cas:dept>
  </cas:attributes>
</cas:authenticationSuccess></cas:serviceResponse>`;

test("CAS login encrypts the password and validates the ticket", async () => {
  const calls: Array<{ url: URL; init?: RequestInit }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof URL ? input.toString() : input);
    calls.push({ url, init });
    if (url.pathname === "/authserver/login" && init?.method === "GET") {
      return new Response(loginPage, {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    if (url.pathname === "/authserver/login" && init?.method === "POST") {
      const headers = new Headers();
      headers.append("location", "https://nova.example/auth/cas/callback?ticket=ST-1");
      headers.append("set-cookie", "CASTGC=TGT-abc; Path=/authserver; HttpOnly");
      return new Response(null, { status: 302, headers });
    }
    if (url.pathname === "/authserver/serviceValidate") {
      assert.equal(url.searchParams.get("ticket"), "ST-1");
      return new Response(successXml, { status: 200 });
    }
    throw new Error(`unexpected CAS request ${url}`);
  };

  const client = new NjuCasClient({
    baseUrl: new URL("https://authserver.nju.edu.cn"),
    serviceUrl: "https://nova.example/auth/cas/callback",
    timeoutMs: 1000,
    logger: createSilentLogger(),
    fetch: fetchImpl,
  });
  const result = await client.login("20250001", "secret-password");
  assert.equal(result.njuSub, "20250001");
  assert.equal(result.castgc, "TGT-abc");
  assert.deepEqual(result.identity.affiliation, ["student"]);
  assert.deepEqual(result.identity.dept, ["软件学院"]);

  const post = calls.find((call) => call.init?.method === "POST");
  assert.ok(post);
  const body = new URLSearchParams(String(post.init?.body));
  assert.notEqual(body.get("password"), "secret-password");
  assert.equal(body.get("dllt"), "mobileLogin");
  assert.equal(body.get("lt"), "LT-1");
  assert.equal(body.get("username"), "20250001");
});

test("CAS rejects invalid credentials without leaking them", async () => {
  const fetchImpl: typeof fetch = async (_input, init) => {
    if (init?.method === "POST") {
      return new Response(`<div id="msg">用户名或密码错误</div>`, { status: 200 });
    }
    return new Response(loginPage, { status: 200 });
  };
  const client = new NjuCasClient({
    baseUrl: new URL("https://authserver.nju.edu.cn"),
    serviceUrl: "https://nova.example/auth/cas/callback",
    timeoutMs: 1000,
    logger: createSilentLogger(),
    fetch: fetchImpl,
  });
  await assert.rejects(
    () => client.login("20250001", "wrong"),
    (error: unknown) =>
      error instanceof AppError && error.code === "AUTH_REQUIRED",
  );
});

test("CAS maps network failures to a stable upstream error", async () => {
  const client = new NjuCasClient({
    baseUrl: new URL("https://authserver.nju.edu.cn"),
    serviceUrl: "https://nova.example/auth/cas/callback",
    timeoutMs: 1000,
    logger: createSilentLogger(),
    fetch: async () => {
      throw new TypeError("network down");
    },
  });
  await assert.rejects(
    () => client.check("TGT-abc"),
    (error: unknown) =>
      error instanceof AppError && error.code === "UPSTREAM_UNAVAILABLE",
  );
});

test("CAS does not treat a 5xx as a dead user session", async () => {
  const client = new NjuCasClient({
    baseUrl: new URL("https://authserver.nju.edu.cn"),
    serviceUrl: "https://nova.example/auth/cas/callback",
    timeoutMs: 1000,
    logger: createSilentLogger(),
    fetch: async () => new Response("temporarily unavailable", { status: 503 }),
  });
  await assert.rejects(
    () => client.check("TGT-abc"),
    (error: unknown) =>
      error instanceof AppError && error.code === "UPSTREAM_UNAVAILABLE",
  );
});
