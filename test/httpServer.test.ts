import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import test from "node:test";
import {
  AppError,
  NOVA_VERSION,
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
    listInstallations: async () => [],
    listAvailableManagedMcpsForUser: async () => [],
    listAgents: async () => [],
    ...overrides.sessions,
  } as unknown as SessionService;
  const oauth = {
    metadata: () => ({ issuer: "https://nova.example" }),
    protectedResourceMetadata: () => ({ resource: "https://nova.example/mcp" }),
    listClientGrantsForUser: async () => [],
    authorizedScopes: async () => [],
    validateAccessToken: async () => {
      throw new Error("unused");
    },
    ...overrides.oauth,
  } as unknown as OAuthService;
  const data = {
    catalog: () => [],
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

test("health check reports the current Nova version", async () => {
  const response = await request(serverUnderTest(), "GET", "/healthz");
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { ok: true, version: NOVA_VERSION });
});

test("removed browser login confirmation routes return 404", async () => {
  const server = serverUnderTest();
  const list = await request(server, "GET", "/dashboard/browser-login");
  assert.equal(list.statusCode, 404);
  const detail = await request(
    server,
    "GET",
    "/dashboard/browser-login/request-1",
  );
  assert.equal(detail.statusCode, 404);
  const approve = await request(
    server,
    "POST",
    "/dashboard/browser-login/request-1/approve",
  );
  assert.equal(approve.statusCode, 404);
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
  const body = response.json<{
    result: { serverInfo: { name: string; version: string } };
  }>();
  assert.equal(body.result.serverInfo.name, "nova-mcp");
  assert.equal(body.result.serverInfo.version, NOVA_VERSION);
});

test("MCP initialize without credentials returns an OAuth challenge", async () => {
  const response = await request(
    serverUnderTest(),
    "POST",
    "/mcp",
    { "content-type": "application/json" },
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { clientInfo: { name: "test-agent" } },
    }),
  );
  assert.equal(response.statusCode, 401);
  assert.match(
    String(response.headers["www-authenticate"]),
    /^Bearer resource_metadata=/,
  );
  assert.match(
    String(response.headers["www-authenticate"]),
    /resource_metadata="https:\/\/nova\.example\/\.well-known\/oauth-protected-resource"/,
  );
  assert.doesNotMatch(String(response.headers["www-authenticate"]), /invalid_token/);
});

test("MCP rejects an invalid OAuth bearer with an OAuth challenge", async () => {
  const response = await request(
    serverUnderTest({
      oauth: {
        validateAccessToken: async () => {
          throw new AppError("AUTH_REQUIRED", "OAuth token 无效或已过期。");
        },
      },
    }),
    "POST",
    "/mcp",
    {
      authorization: "Bearer invalid",
      "content-type": "application/json",
    },
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {},
    }),
  );
  assert.equal(response.statusCode, 401);
  assert.match(String(response.headers["www-authenticate"]), /error="invalid_token"/);
  assert.match(
    String(response.headers["www-authenticate"]),
    /oauth-protected-resource/,
  );
});

test("managed MCP rejects an invalid OAuth bearer with an OAuth challenge", async () => {
  const response = await request(
    serverUnderTest({
      oauth: {
        validateAccessToken: async () => {
          throw new AppError("AUTH_REQUIRED", "OAuth token 无效或已过期。");
        },
      },
    }),
    "POST",
    "/mcp/calendar",
    {
      authorization: "Bearer invalid",
      "content-type": "application/json",
    },
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {},
    }),
  );
  assert.equal(response.statusCode, 401);
  assert.match(String(response.headers["www-authenticate"]), /error="invalid_token"/);
  assert.match(
    String(response.headers["www-authenticate"]),
    /oauth-protected-resource/,
  );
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

test("OAuth consent grants all requested scopes without per-scope inputs", async () => {
  let authorizedScope: string | undefined;
  let authorizedLabel: string | null | undefined;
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
        authorizedScope = input.scope;
        authorizedLabel = input.deviceLabel;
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
  assert.match(consent.body(), /name="scope" value="nju-academic:read nju-library:read"/);
  assert.match(consent.body(), /授权请求/);
  assert.doesNotMatch(consent.body(), /本次授予的 scope/);
  assert.doesNotMatch(consent.body(), /type="checkbox"/);
  assert.doesNotMatch(consent.body(), /requested_scope/);

  const form = new URLSearchParams(authorize);
  form.set("decision", "allow");
  form.set("device_label", "  Office   Desktop  ");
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
  assert.equal(authorizedScope, "nju-academic:read nju-library:read");
  assert.equal(authorizedLabel, "  Office   Desktop  ");
});

test("OAuth consent requires an explicit browser-risk confirmation", async () => {
  let authorized = false;
  const oauthClient = {
    clientId: "client-1",
    clientSecretHash: null,
    clientName: "Browser Client",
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
      authorize: async () => {
        authorized = true;
        return {
          redirectUrl: "https://client.example/callback?code=nova_ac_test",
        };
      },
    },
  });
  const cfg = config();
  const cookie = `nova_portal=${new PortalCookieCodec(
    cfg.keyRing.cookieHmac,
    clock,
  ).encode(user.id, 3600)}`;
  const query = new URLSearchParams({
    client_id: "client-1",
    redirect_uri: "https://client.example/callback",
    response_type: "code",
    scope: "nova-browser:interact",
    state: "state-1",
    code_challenge: "a".repeat(43),
    code_challenge_method: "S256",
  });
  const consent = await request(
    server,
    "GET",
    `/oauth/authorize?${query}`,
    { cookie },
  );
  assert.match(consent.body(), /浏览器交互能力/);
  assert.match(consent.body(), /无需逐次确认/);
  assert.match(consent.body(), /name="risk_ack"/);

  const form = new URLSearchParams(query);
  form.set("decision", "allow");
  const missing = await request(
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
  assert.equal(missing.statusCode, 400);
  assert.equal(authorized, false);

  form.set("risk_ack", "1");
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
  assert.equal(authorized, true);
});

test("OAuth client revocation requires same-origin and a portal login", async () => {
  const crossSite = await request(
    serverUnderTest(),
    "POST",
    "/oauth/clients/revoke",
    {
      origin: "https://evil.example",
      "content-type": "application/x-www-form-urlencoded",
    },
    "client_id=nova_client_test",
  );
  assert.equal(crossSite.statusCode, 403);

  const noLogin = await request(
    serverUnderTest(),
    "POST",
    "/oauth/clients/revoke",
    {
      origin: "https://nova.example",
      "content-type": "application/x-www-form-urlencoded",
    },
    "client_id=nova_client_test",
  );
  assert.equal(noLogin.statusCode, 303);
  assert.equal(
    noLogin.headers.location,
    "/login?returnTo=%2Fdashboard",
  );
});

test("OAuth client revocation clears only the current user's client", async () => {
  let revoked: { userId: string; clientId: string } | null = null;
  const server = serverUnderTest({
    sessions: {
      getUser: async () => user,
      hasActiveSession: async () => true,
      revokeOAuthClientGrant: async (userId, clientId) => {
        revoked = { userId, clientId };
      },
    },
  });
  const cfg = config();
  const cookie = `nova_portal=${new PortalCookieCodec(
    cfg.keyRing.cookieHmac,
    clock,
  ).encode(user.id, 3600)}`;
  const response = await request(
    server,
    "POST",
    "/oauth/clients/revoke",
    {
      cookie,
      origin: "https://nova.example",
      "content-type": "application/x-www-form-urlencoded",
    },
    "client_id=nova_client_test",
  );

  assert.equal(response.statusCode, 303);
  assert.equal(response.headers.location, "/dashboard?ok=revoked#oauth");
  assert.deepEqual(revoked, {
    userId: user.id,
    clientId: "nova_client_test",
  });
});

test("OAuth client revocation rejects a malformed client id", async () => {
  const server = serverUnderTest({
    sessions: {
      getUser: async () => user,
      hasActiveSession: async () => true,
    },
  });
  const cfg = config();
  const cookie = `nova_portal=${new PortalCookieCodec(
    cfg.keyRing.cookieHmac,
    clock,
  ).encode(user.id, 3600)}`;
  const response = await request(
    server,
    "POST",
    "/oauth/clients/revoke",
    {
      cookie,
      origin: "https://nova.example",
      "content-type": "application/x-www-form-urlencoded",
    },
    "client_id=bad%20client",
  );

  assert.equal(response.statusCode, 400);
  assert.equal(response.json<{ error: { code: string } }>().error.code, "INVALID_INPUT");
});

test("dashboard install grants only scopes already authorized for the client", async () => {
  let installed: Parameters<SessionService["installManagedMcp"]>[0] | null = null;
  const academic = {
    ...mcp("Academic"),
    allowedScopes: ["nju-academic:read", "nju-library:read"],
  };
  const server = serverUnderTest({
    sessions: {
      getUser: async () => user,
      hasActiveSession: async () => true,
      getManagedMcpBySlug: async () => academic,
      installManagedMcp: async (input) => {
        installed = input;
        return installation;
      },
    },
    oauth: {
      authorizedScopes: async () => ["nju-library:read", "nju-card:read"],
    },
  });
  const cfg = config();
  const cookie = `nova_portal=${new PortalCookieCodec(
    cfg.keyRing.cookieHmac,
    clock,
  ).encode(user.id, 3600)}`;
  const response = await request(
    server,
    "POST",
    "/dashboard/install",
    {
      cookie,
      origin: "https://nova.example",
      "content-type": "application/x-www-form-urlencoded",
    },
    new URLSearchParams({
      slug: "calendar",
      principal: "oauth_client:client-1",
    }).toString(),
  );

  assert.equal(response.statusCode, 303);
  assert.equal(response.headers.location, "/dashboard?ok=installed#installed");
  assert.deepEqual(installed, {
    userId: user.id,
    principal: { kind: "oauth_client", id: "client-1" },
    slug: "calendar",
    scopes: ["nju-library:read"],
  });
});

test("dashboard uninstall receives the hidden principal", async () => {
  let removed: Parameters<SessionService["uninstallManagedMcp"]>[0] | null = null;
  const server = serverUnderTest({
    sessions: {
      getUser: async () => user,
      hasActiveSession: async () => true,
      uninstallManagedMcp: async (input) => {
        removed = input;
        return true;
      },
    },
  });
  const cfg = config();
  const cookie = `nova_portal=${new PortalCookieCodec(
    cfg.keyRing.cookieHmac,
    clock,
  ).encode(user.id, 3600)}`;
  const response = await request(
    server,
    "POST",
    "/dashboard/uninstall",
    {
      cookie,
      origin: "https://nova.example",
      "content-type": "application/x-www-form-urlencoded",
    },
    new URLSearchParams({
      slug: "calendar",
      principal: "agent:agent-1",
    }).toString(),
  );

  assert.equal(response.statusCode, 303);
  assert.equal(response.headers.location, "/dashboard?ok=uninstalled#installed");
  assert.deepEqual(removed, {
    userId: user.id,
    principal: { kind: "agent", id: "agent-1" },
    slug: "calendar",
  });
});

test("dashboard installs reject cross-site posts", async () => {
  const response = await request(
    serverUnderTest(),
    "POST",
    "/dashboard/install",
    {
      origin: "https://evil.example",
      "content-type": "application/x-www-form-urlencoded",
    },
    "slug=calendar&principal=agent:test",
  );

  assert.equal(response.statusCode, 403);
});

test("documentation routes render separate task pages", async () => {
  const server = serverUnderTest({
    data: {
      catalog: () => [{
        namespace: "academic",
        resource: "timetable",
        schema: "nju.academic.timetable",
        version: 1,
        scope: "nju-academic:read",
        params: ["term"],
        description: "课程表",
        dataExample: { courses: [] },
        schemaFields: [],
      }],
    },
  });
  const quickStart = await request(server, "GET", "/docs/quick-start");
  assert.equal(quickStart.statusCode, 200);
  assert.match(quickStart.body(), /完成 OAuth 授权/);
  assert.match(quickStart.body(), /\/dashboard/);

  const data = await request(server, "GET", "/docs/data");
  assert.equal(data.statusCode, 200);
  assert.match(data.body(), /SCOPE_REQUIRED/);

  const api = await request(server, "GET", "/docs/api");
  assert.equal(api.statusCode, 200);
  assert.match(api.body(), /href="\/docs\/api\/academic\/timetable"/);
  assert.match(api.body(), /响应信封/);

  const apiResource = await request(
    server,
    "GET",
    "/docs/api/academic/timetable",
  );
  assert.equal(apiResource.statusCode, 200);
  assert.match(apiResource.body(), /nju\.academic\.timetable/);
  assert.match(apiResource.body(), /nju:\/\/academic\/timetable/);
});

test("application detail is read-only", async () => {
  const server = serverUnderTest({
    sessions: {
      getUser: async () => user,
      hasActiveSession: async () => true,
      getManagedMcpBySlug: async () => mcp("Academic"),
    },
  });
  const cfg = config();
  const cookie = `nova_portal=${new PortalCookieCodec(
    cfg.keyRing.cookieHmac,
    clock,
  ).encode(user.id, 3600)}`;
  const response = await request(
    server,
    "GET",
    "/apps/calendar",
    { cookie },
  );

  assert.equal(response.statusCode, 200);
  assert.doesNotMatch(response.body(), /<form\b/);
  assert.match(response.body(), /前往控制台管理/);
});
