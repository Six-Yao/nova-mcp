import assert from "node:assert/strict";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import {
  createKeyRing,
  createSilentLogger,
  type ManagedMcp,
  type ManagedMcpProxyStore,
} from "../src/core/api.js";
import { ManagedMcpProxy } from "../src/mcp/api.js";
import type { SessionService } from "../src/auth/api.js";
import { authContext, installation } from "./helpers.js";

const keyRing = createKeyRing(Buffer.alloc(32, 6));
const clock = { now: () => new Date("2026-01-01T00:00:00Z") };

class FakeResponse extends Writable {
  statusCode = 200;
  headersSent = false;
  readonly headers: Record<string, string> = {};
  readonly chunks: Buffer[] = [];

  setHeader(name: string, value: string | number | readonly string[]): this {
    this.headers[name.toLowerCase()] = Array.isArray(value)
      ? value.join(", ")
      : String(value);
    return this;
  }

  writeHead(status: number, headers: Record<string, string> = {}): this {
    this.statusCode = status;
    this.headersSent = true;
    for (const [name, value] of Object.entries(headers)) {
      this.headers[name.toLowerCase()] = value;
    }
    return this;
  }

  override _write(
    chunk: Buffer,
    _encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.chunks.push(Buffer.from(chunk));
    callback();
  }

  override end(callback?: () => void): this {
    super.end(callback);
    return this;
  }

  body(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

function fakeRequest(
  body: string,
  headers: Record<string, string>,
): Readable {
  const request = Readable.from(body ? [Buffer.from(body)] : []);
  Object.assign(request, {
    method: "POST",
    url: "/mcp/calendar",
    headers,
  });
  return request;
}

async function waitForFinish(response: Writable): Promise<void> {
  if (response.writableEnded) return;
  await new Promise<void>((resolve) => response.once("finish", resolve));
}

function mcpWithUrl(url: string, allowedScopes = ["nju-academic:read"]): ManagedMcp {
  return {
    id: installation.managedMcpId,
    slug: "calendar",
    name: "Calendar",
    audience: "calendar",
    upstreamUrl: url,
    description: "",
    allowedScopes,
    requiredAttributes: {},
    status: "published",
    createdAt: clock.now(),
    updatedAt: clock.now(),
  };
}

function fakeSessions(
  scopes = ["nju-academic:read"],
  fileToken: string | null = null,
): SessionService {
  return {
    authorizeManagedMcp: async () => ({
      installation: { ...installation, scopes },
      session: { ...authContext.njuSession, castgcEnvelope: "unused" },
    }),
    assertion: async () => ({
      assertion: "assertion-jwt",
      expiresAt: clock.now(),
      audience: "calendar",
      scopes,
      keyId: keyRing.assertionKeyId,
    }),
    issueDataToken: async () => ({ token: "data-token", expiresAt: clock.now() }),
    issueFileToken: async () =>
      fileToken ? { token: fileToken, expiresAt: clock.now() } : null,
  } as unknown as SessionService;
}

test("managed proxy strips client credentials and encrypts upstream sessions", async () => {
  const captured: {
    session?: Parameters<ManagedMcpProxyStore["putManagedSession"]>[0];
    headers?: Headers;
  } = {};
  const store: ManagedMcpProxyStore = {
    getManagedMcpBySlug: async () => mcpWithUrl("https://upstream.example/mcp"),
    getManagedSessionByHash: async () => null,
    putManagedSession: async (input) => {
      captured.session = input;
    },
  };
  const fetchImpl: typeof fetch = async (_input, init) => {
    captured.headers = new Headers(init?.headers);
    const headers = new Headers();
    headers.set("content-type", "application/json");
    headers.append("mcp-session-id", "upstream-session-secret");
    headers.append("set-cookie", "leak=1");
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
  };
  const proxy = new ManagedMcpProxy({
    store,
    sessions: fakeSessions(),
    keyRing,
    clock,
    logger: createSilentLogger(),
    fetch: fetchImpl,
  });
  const response = new FakeResponse();
  await proxy.handle(
    fakeRequest(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      {
        authorization: "Bearer client-oauth-token",
        cookie: "CASTGC=must-not-leak",
        "mcp-session-id": "client-session",
        "content-type": "application/json",
      },
    ) as unknown as Parameters<ManagedMcpProxy["handle"]>[0],
    response as unknown as Parameters<ManagedMcpProxy["handle"]>[1],
    {
      slug: "calendar",
      auth: authContext,
      clientSessionToken: null,
      requestId: "req-1",
    },
  );
  await waitForFinish(response);
  assert.equal(response.statusCode, 200);
  assert.match(response.headers["mcp-session-id"] ?? "", /^nova_mps_/);
  assert.equal(response.headers["set-cookie"], undefined);
  assert.deepEqual(JSON.parse(response.body()), { ok: true });

  assert.equal(captured.headers?.get("authorization"), "Bearer assertion-jwt");
  assert.equal(captured.headers?.get("x-nova-data-token"), "data-token");
  assert.equal(captured.headers?.get("x-nova-file-token"), null);
  assert.equal(captured.headers?.get("x-nova-mcp-slug"), "calendar");
  assert.equal(captured.headers?.get("cookie"), null);
  assert.equal(captured.headers?.get("mcp-session-id"), null);
  assert.ok(captured.session);
  assert.ok(!captured.session.upstreamSessionEnvelope.includes("upstream-session-secret"));
});

test("managed proxy forwards the file token only when supplied and keeps client credentials stripped", async () => {
  const captured: Headers[] = [];
  const store: ManagedMcpProxyStore = {
    getManagedMcpBySlug: async () => mcpWithUrl("https://upstream.example/mcp"),
    getManagedSessionByHash: async () => null,
    putManagedSession: async () => undefined,
  };
  const fetchImpl: typeof fetch = async (_input, init) => {
    captured.push(new Headers(init?.headers));
    return new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const proxy = new ManagedMcpProxy({
    store,
    sessions: fakeSessions(["nju-academic:read"], "file-token"),
    keyRing,
    clock,
    logger: createSilentLogger(),
    fetch: fetchImpl,
  });
  const response = new FakeResponse();
  await proxy.handle(
    fakeRequest("{}", {
      authorization: "Bearer client-oauth-token",
      cookie: "CASTGC=must-not-leak",
      "mcp-session-id": "client-session",
      "x-nova-file-token": "client-forged-file-token",
      "content-type": "application/json",
    }) as unknown as Parameters<ManagedMcpProxy["handle"]>[0],
    response as unknown as Parameters<ManagedMcpProxy["handle"]>[1],
    {
      slug: "calendar",
      auth: authContext,
      clientSessionToken: null,
      requestId: "req-file",
    },
  );
  await waitForFinish(response);

  const headers = captured[0]!;
  assert.equal(headers.get("x-nova-file-token"), "file-token");
  assert.equal(headers.get("authorization"), "Bearer assertion-jwt");
  assert.equal(headers.get("cookie"), null);
  assert.equal(headers.get("mcp-session-id"), null);
});

test("managed proxy rejects upstream redirects", async () => {
  const proxy = new ManagedMcpProxy({
    store: {
      getManagedMcpBySlug: async () => mcpWithUrl("https://upstream.example/mcp", []),
      getManagedSessionByHash: async () => null,
      putManagedSession: async () => undefined,
    },
    sessions: fakeSessions([]),
    keyRing,
    clock,
    logger: createSilentLogger(),
    fetch: async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://evil.example/" },
      }),
  });
  const response = new FakeResponse();
  await assert.rejects(
    () =>
      proxy.handle(
        fakeRequest("{}", {}) as unknown as Parameters<ManagedMcpProxy["handle"]>[0],
        response as unknown as Parameters<ManagedMcpProxy["handle"]>[1],
        {
          slug: "calendar",
          auth: authContext,
          clientSessionToken: null,
          requestId: "req-2",
        },
      ),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "UPSTREAM_UNAVAILABLE",
  );
});

test("managed proxy blocks direct browser login handoff calls", async () => {
  let upstreamCalls = 0;
  const proxy = new ManagedMcpProxy({
    store: {
      getManagedMcpBySlug: async () =>
        mcpWithUrl("https://browser.example/mcp", ["nova-browser:interact"]),
      getManagedSessionByHash: async () => null,
      putManagedSession: async () => undefined,
    },
    sessions: fakeSessions(["nova-browser:interact"]),
    keyRing,
    clock,
    logger: createSilentLogger(),
    fetch: async () => {
      upstreamCalls += 1;
      throw new Error("upstream must not be called");
    },
  });
  const response = new FakeResponse();
  await assert.rejects(
    () =>
      proxy.handle(
        fakeRequest(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "nova_browser_login_handoff",
              arguments: {
                sessionId: "session-1",
                serviceUrl: "https://ehall.nju.edu.cn",
                loginUrl: "https://ehall.nju.edu.cn?ticket=ST-forged",
              },
            },
          }),
          { "content-type": "application/json" },
        ) as unknown as Parameters<ManagedMcpProxy["handle"]>[0],
        response as unknown as Parameters<ManagedMcpProxy["handle"]>[1],
        {
          slug: "browser",
          auth: authContext,
          clientSessionToken: null,
          requestId: "req-handoff",
        },
      ),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      error.code === "ACCESS_DENIED",
  );
  assert.equal(upstreamCalls, 0);
});

test("managed proxy carries browser scope in the standard assertion only", async () => {
  const scopes = ["nova-browser:interact"];
  const captured: Headers[] = [];
  let assertedScopes: string[] | undefined;
  const sessions = fakeSessions(scopes) as SessionService & {
    assertion: (
      auth: typeof authContext,
      audience: string,
      scopes?: string[],
    ) => Promise<{
      assertion: string;
      expiresAt: Date;
      audience: string;
      scopes: string[];
      keyId: string;
    }>;
  };
  sessions.assertion = async (_auth, audience, requested) => {
    assertedScopes = requested;
    return {
      assertion: "assertion-jwt",
      expiresAt: clock.now(),
      audience,
      scopes: requested ?? [],
      keyId: keyRing.assertionKeyId,
    };
  };
  const proxy = new ManagedMcpProxy({
    store: {
      getManagedMcpBySlug: async () =>
        mcpWithUrl("https://browser.example/mcp", scopes),
      getManagedSessionByHash: async () => null,
      putManagedSession: async () => undefined,
    },
    sessions,
    keyRing,
    clock,
    logger: createSilentLogger(),
    fetch: async (_input, init) => {
      captured.push(new Headers(init?.headers));
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const response = new FakeResponse();
  await proxy.handle(
    fakeRequest(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      { accept: "application/json" },
    ) as unknown as Parameters<ManagedMcpProxy["handle"]>[0],
    response as unknown as Parameters<ManagedMcpProxy["handle"]>[1],
    {
      slug: "calendar",
      auth: authContext,
      clientSessionToken: null,
      requestId: "request-1",
    },
  );
  assert.deepEqual(assertedScopes, scopes);
  assert.equal(captured[0]?.get("authorization"), "Bearer assertion-jwt");
  assert.equal(captured[0]?.get("x-nova-browser-token"), null);
});
