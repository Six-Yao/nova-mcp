import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import test from "node:test";
import {
  createSilentLogger,
  loadConfig,
  type ManagedMcp,
} from "../src/core/api.js";
import { PortalCookieCodec } from "../src/portal/api.js";
import { createHttpServer } from "../src/server/api.js";
import type { SessionService } from "../src/auth/api.js";
import type { OAuthService } from "../src/oauth/api.js";
import type { DataPlane } from "../src/data/api.js";
import type { McpTools, ManagedMcpProxy } from "../src/mcp/api.js";
import { FakeResponse, fakeIncoming, finish } from "./fakeHttp.js";
import { installation, user } from "./helpers.js";

const clock = { now: () => new Date("2026-01-01T00:00:00Z") };

function config() {
  return loadConfig({
    NOVA_MASTER_KEY: Buffer.alloc(32, 9).toString("base64"),
    NOVA_DATABASE_URL: "postgres://unused",
    NOVA_PUBLIC_BASE_URL: "https://nova.example",
  });
}

function mcp(name: string): ManagedMcp {
  return {
    id: installation.managedMcpId,
    slug: "calendar",
    name,
    audience: "calendar",
    upstreamUrl: "https://upstream.example/mcp",
    description: "",
    allowedScopes: [],
    requiredAttributes: {},
    status: "published",
    createdAt: clock.now(),
    updatedAt: clock.now(),
  };
}

function serverUnderTest(overrides: {
  sessions?: Partial<SessionService>;
  oauth?: Partial<OAuthService>;
  data?: Partial<DataPlane>;
  proxy?: Partial<ManagedMcpProxy>;
} = {}) {
  const cfg = config();
  const sessions = {
    listPublishedManagedMcps: async () => [mcp("<script>alert(1)</script>")],
    createEmptyAgentSession: async () => ({
      sessionId: "agent-session-id",
      token: "nova_as_test",
    }),
    resolveAgentSession: async () => ({
      sessionId: "agent-session-id",
      clientName: "test",
      context: null,
    }),
    ...overrides.sessions,
  } as unknown as SessionService;
  const oauth = {
    metadata: () => ({ issuer: "https://nova.example" }),
    protectedResourceMetadata: () => ({ resource: "https://nova.example/mcp" }),
    validateAccessToken: async () => {
      throw new Error("unused");
    },
    ...overrides.oauth,
  } as unknown as OAuthService;
  const data = {
    discover: async () => ({ resources: [] }),
    read: async () => {
      throw new Error("unused");
    },
    ...overrides.data,
  } as unknown as DataPlane;
  const proxy = {
    handle: async () => {
      throw new Error("unused");
    },
    ...overrides.proxy,
  } as unknown as ManagedMcpProxy;
  const tools = {
    list: () => [],
    call: async () => ({ content: [{ type: "text", text: "{}" }] }),
  } as unknown as McpTools;
  return createHttpServer({
    config: cfg,
    logger: createSilentLogger(),
    clock,
    sessions,
    oauth,
    portalCookie: new PortalCookieCodec(cfg.keyRing.cookieHmac, clock),
    tools,
    proxy,
    data,
  });
}

async function request(
  server: ReturnType<typeof createHttpServer>,
  method: string,
  url: string,
  headers: Record<string, string> = {},
  body = "",
): Promise<FakeResponse> {
  const response = new FakeResponse();
  server.emit(
    "request",
    fakeIncoming(method, url, headers, body) as unknown as IncomingMessage,
    response,
  );
  await finish(response);
  return response;
}

test("home page escapes managed MCP content", async () => {
  const response = await request(serverUnderTest(), "GET", "/");
  assert.equal(response.statusCode, 200);
  assert.match(response.body(), /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(response.body(), /<script>alert\(1\)<\/script>/);
});

test("MCP initialize with ?session=1 creates an Agent session", async () => {
  const response = await request(
    serverUnderTest(),
    "POST",
    "/mcp?session=1",
    { "content-type": "application/json" },
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "test-agent" } },
    }),
  );
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers["mcp-session-id"], "nova_as_test");
  const body = response.json<{ result: { serverInfo: { name: string } } }>();
  assert.equal(body.result.serverInfo.name, "nova-mcp");
});

test("managed MCP and data endpoints require credentials", async () => {
  const managed = await request(
    serverUnderTest(),
    "POST",
    "/mcp/calendar",
    { accept: "text/html" },
    "{}",
  );
  assert.equal(managed.statusCode, 401);
  assert.doesNotMatch(managed.body(), /<html/i);
  assert.match(managed.body(), /"error"/);
  assert.match(
    String(managed.headers["www-authenticate"]),
    /oauth-protected-resource/,
  );
  const data = await request(serverUnderTest(), "GET", "/nju/v1/resources");
  assert.equal(data.statusCode, 401);
});

test("cross-site portal POST is rejected", async () => {
  const response = await request(
    serverUnderTest(),
    "POST",
    "/login",
    {
      origin: "https://evil.example",
      "content-type": "application/x-www-form-urlencoded",
    },
    "username=a&password=b",
  );
  assert.equal(response.statusCode, 403);
});

test("malformed portal cookies do not break public requests", async () => {
  const response = await request(
    serverUnderTest(),
    "GET",
    "/dashboard",
    { cookie: "nova_portal=%E0%A4%A" },
  );
  assert.equal(response.statusCode, 303);
});

test("OAuth consent accepts multiple requested scopes", async () => {
  let granted: string | undefined;
  const oauthClient = {
    clientId: "client-1",
    clientSecretHash: null,
    clientName: "Test Client",
    redirectUris: ["https://client.example/callback"],
    grantTypes: ["authorization_code"],
    tokenEndpointAuthMethod: "none" as const,
    createdAt: clock.now(),
    updatedAt: clock.now(),
  };
  const server = serverUnderTest({
    sessions: {
      getUser: async () => user,
      hasActiveSession: async () => true,
    },
    oauth: {
      validateAuthorizeRequest: async () => oauthClient,
      authorize: async (input) => {
        granted = input.grantedScope;
        return {
          redirectUrl:
            "https://client.example/callback?code=nova_ac_test&state=state-1",
        };
      },
    },
  });
  const cfg = config();
  const cookie = `nova_portal=${new PortalCookieCodec(
    cfg.keyRing.cookieHmac,
    clock,
  ).encode(user.id, 3600)}`;
  const authorize = new URLSearchParams({
    client_id: "client-1",
    redirect_uri: "https://client.example/callback",
    response_type: "code",
    scope: "nju-academic:read nju-library:read",
    state: "state-1",
    code_challenge: "a".repeat(43),
    code_challenge_method: "S256",
  });

  const consent = await request(
    server,
    "GET",
    `/oauth/authorize?${authorize}`,
    { cookie },
  );
  assert.equal(consent.statusCode, 200);
  assert.match(
    consent.body(),
    /name="requested_scope" value="nju-academic:read nju-library:read"/,
  );

  const form = new URLSearchParams(authorize);
  form.set("requested_scope", authorize.get("scope") ?? "");
  form.delete("scope");
  form.set("decision", "allow");
  form.append("scope", "nju-academic:read");
  form.append("scope", "nju-library:read");
  const approved = await request(
    server,
    "POST",
    "/oauth/authorize",
    {
      cookie,
      origin: "https://nova.example",
      "content-type": "application/x-www-form-urlencoded",
    },
    form.toString(),
  );
  assert.equal(approved.statusCode, 303);
  assert.equal(granted, "nju-academic:read nju-library:read");
});
