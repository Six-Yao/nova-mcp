import assert from "node:assert/strict";
import test from "node:test";
import {
  AppError,
  BROWSER_SCOPE,
  createKeyRing,
  createSilentLogger,
  type AuthContext,
  type ManagedMcp,
  type ManagedMcpInstallation,
} from "../src/core/api.js";
import { SessionService, type SessionService as SessionServiceType } from "../src/auth/api.js";
import type { Store } from "../src/persistence/api.js";
import {
  HttpManagedMcpToolInvoker,
  McpTools,
  type McpToolResult,
  type ManagedMcpToolInvoker,
} from "../src/mcp/api.js";
import { authContext, boxProvisioner, installation, njuSession } from "./helpers.js";

const clock = { now: () => new Date("2026-01-01T00:00:00Z") };
const keyRing = createKeyRing(Buffer.alloc(32, 9));

const agentAuth: AuthContext = {
  ...authContext,
  principal: { kind: "agent", id: "agent-1" },
  agentId: "agent-1",
  scopes: [],
};

function mcp(overrides: Partial<ManagedMcp> = {}): ManagedMcp {
  return {
    id: installation.managedMcpId,
    slug: "calendar",
    name: "Calendar",
    audience: "calendar",
    upstreamUrl: "https://calendar.example/mcp",
    description: "",
    allowedScopes: ["nju-academic:read"],
    requiredAttributes: {},
    status: "published",
    createdAt: clock.now(),
    updatedAt: clock.now(),
    ...overrides,
  };
}

function installed(
  overrides: Partial<ManagedMcpInstallation> = {},
): ManagedMcpInstallation {
  return { ...installation, ...overrides };
}

function tools(
  overrides: {
    sessions?: Partial<SessionServiceType>;
    oauthScopes?: { authorizedScopes(userId: string, clientId: string): Promise<string[]> };
    createInvoker?: (auth: AuthContext) => ManagedMcpToolInvoker;
  } = {},
): McpTools {
  const sessions = {
    listAvailableManagedMcps: async () => [],
    listInstallations: async () => [],
    getManagedMcpBySlug: async () => null,
    installManagedMcp: async () => installation,
    uninstallManagedMcp: async () => false,
    ...overrides.sessions,
  } as unknown as SessionServiceType;
  return new McpTools(sessions, createSilentLogger(), {
    oauthScopes: overrides.oauthScopes,
    createInvoker: overrides.createInvoker,
  });
}

function payload(result: McpToolResult): Record<string, unknown> {
  const block = result.content[0];
  assert.ok(block && block.type === "text" && typeof block.text === "string");
  return JSON.parse(block.text) as Record<string, unknown>;
}

function hasCode(code: string) {
  return (error: unknown) => error instanceof AppError && error.code === code;
}

test("nova_list_mcps only shows installations of the current principal", async () => {
  const zulu = mcp({
    id: "mcp-zulu",
    slug: "zulu",
    name: "Zulu",
    allowedScopes: ["nju-card:read"],
  });
  const alpha = mcp({
    id: "mcp-alpha",
    slug: "alpha",
    name: "Alpha",
    allowedScopes: ["nju-academic:read"],
  });
  const clientTools = tools({
    sessions: {
      listAvailableManagedMcps: async () => [zulu, alpha],
      listInstallations: async () => [
        {
          installation: installed({
            managedMcpId: zulu.id,
            principalKind: "oauth_client",
            principalId: authContext.principal.id,
          }),
          managedMcp: zulu,
        },
        {
          installation: installed({
            managedMcpId: alpha.id,
            principalKind: "agent",
            principalId: "agent-1",
          }),
          managedMcp: alpha,
        },
      ],
    },
  });

  const all = payload(
    await clientTools.call(
      "nova_list_mcps",
      {},
      { auth: authContext, agentSessionId: null },
    ),
  );
  assert.deepEqual(all.principal, {
    kind: "oauth_client",
    id: authContext.principal.id,
  });
  const mcps = all.mcps as Array<Record<string, unknown>>;
  assert.deepEqual(
    mcps.map((entry) => entry.slug),
    ["alpha", "zulu"],
  );
  assert.equal(mcps[0]?.installed, false);
  assert.deepEqual(mcps[0]?.grantedScopes, []);
  assert.equal(mcps[1]?.installed, true);
  assert.deepEqual(mcps[1]?.grantedScopes, ["nju-academic:read"]);

  const onlyInstalled = payload(
    await clientTools.call(
      "nova_list_mcps",
      { installedOnly: true },
      { auth: authContext, agentSessionId: null },
    ),
  );
  assert.deepEqual(
    (onlyInstalled.mcps as Array<Record<string, unknown>>).map(
      (entry) => entry.slug,
    ),
    ["zulu"],
  );
});

test("available MCP discovery filters required identity attributes", async () => {
  const general = mcp({ id: "general", slug: "general" });
  const facultyOnly = mcp({
    id: "faculty",
    slug: "faculty",
    requiredAttributes: { affiliation: ["faculty"] },
  });
  const studentOnly = mcp({
    id: "student",
    slug: "student",
    requiredAttributes: { affiliation: ["student"] },
  });
  const service = new SessionService({
    store: {
      listPublishedManagedMcps: async () => [general, facultyOnly, studentOnly],
      findUserById: async () => authContext.user,
    } as unknown as Store,
    cas: {
      login: async () => {
        throw new Error("unused");
      },
      check: async () => {
        throw new Error("unused");
      },
      issueServiceTicket: async () => {
        throw new Error("unused");
      },
    },
    keyRing,
    clock,
    logger: createSilentLogger(),
    assertionIssuer: "https://nova.example",
    assertionTtlSeconds: 300,
    dataTokenTtlSeconds: 90,
    agentSessionTtlSeconds: 3600,
    boxProvisioner,
  });

  const available = await service.listAvailableManagedMcps(authContext);
  assert.deepEqual(
    available.map((entry) => entry.slug),
    ["general", "student"],
  );
  const availableForUser = await service.listAvailableManagedMcpsForUser(
    authContext.user.id,
  );
  assert.deepEqual(
    availableForUser.map((entry) => entry.slug),
    ["general", "student"],
  );
});

test("nova_install_mcp grants all allowed scopes to an Agent", async () => {
  const calendar = mcp({
    allowedScopes: ["nju-academic:read", "nju-library:read"],
  });
  let input: Parameters<SessionServiceType["installManagedMcp"]>[0] | null = null;
  const agentTools = tools({
    sessions: {
      getManagedMcpBySlug: async () => calendar,
      installManagedMcp: async (value) => {
        input = value;
        return installed({
          managedMcpId: calendar.id,
          principalKind: "agent",
          principalId: "agent-1",
          scopes: calendar.allowedScopes,
        });
      },
    },
  });

  const result = payload(
    await agentTools.call(
      "nova_install_mcp",
      { slug: "calendar" },
      { auth: agentAuth, agentSessionId: "agent-session" },
    ),
  );
  assert.deepEqual(input, {
    userId: agentAuth.user.id,
    principal: agentAuth.principal,
    slug: "calendar",
    scopes: ["nju-academic:read", "nju-library:read"],
  });
  assert.equal(result.installed, true);
  assert.deepEqual(result.scopes, ["nju-academic:read", "nju-library:read"]);
});

test("nova_install_mcp asks the user first for browser capability", async () => {
  const browser = mcp({
    slug: "browser",
    allowedScopes: [BROWSER_SCOPE],
  });
  let input: Parameters<SessionServiceType["installManagedMcp"]>[0] | null = null;
  const agentTools = tools({
    sessions: {
      getManagedMcpBySlug: async () => browser,
      installManagedMcp: async (value) => {
        input = value;
        return installed({
          managedMcpId: browser.id,
          principalKind: "agent",
          principalId: "agent-1",
          scopes: [BROWSER_SCOPE],
        });
      },
    },
  });

  const pending = payload(
    await agentTools.call(
      "nova_install_mcp",
      { slug: "browser" },
      { auth: agentAuth, agentSessionId: "agent-session" },
    ),
  );
  assert.equal(pending.installed, false);
  assert.equal(pending.needsUserApproval, true);
  assert.equal(typeof pending.reason, "string");
  assert.equal(input, null);

  const approved = payload(
    await agentTools.call(
      "nova_install_mcp",
      { slug: "browser", userApproved: true },
      { auth: agentAuth, agentSessionId: "agent-session" },
    ),
  );
  assert.equal(approved.installed, true);
  assert.deepEqual(input, {
    userId: agentAuth.user.id,
    principal: agentAuth.principal,
    slug: "browser",
    scopes: [BROWSER_SCOPE],
    riskAcknowledged: true,
  });
});

test("nova_install_mcp cannot expand an OAuth client's authorized scopes", async () => {
  const calendar = mcp({
    allowedScopes: ["nju-academic:read", "nju-library:read"],
  });
  let input: Parameters<SessionServiceType["installManagedMcp"]>[0] | null = null;
  let lookup: { userId: string; clientId: string } | null = null;
  const clientTools = tools({
    sessions: {
      getManagedMcpBySlug: async () => calendar,
      installManagedMcp: async (value) => {
        input = value;
        return installed({
          managedMcpId: calendar.id,
          principalKind: "oauth_client",
          principalId: authContext.principal.id,
          scopes: ["nju-library:read"],
        });
      },
    },
    oauthScopes: {
      authorizedScopes: async (userId, clientId) => {
        lookup = { userId, clientId };
        return ["nju-library:read", "nju-card:read"];
      },
    },
  });

  await clientTools.call(
    "nova_install_mcp",
    { slug: "calendar" },
    { auth: authContext, agentSessionId: null },
  );
  assert.deepEqual(lookup, {
    userId: authContext.user.id,
    clientId: authContext.principal.id,
  });
  assert.deepEqual(input, {
    userId: authContext.user.id,
    principal: authContext.principal,
    slug: "calendar",
    scopes: ["nju-library:read"],
  });
});

test("nova_install_mcp rejects missing or disabled MCPs", async () => {
  const missing = tools({
    sessions: { getManagedMcpBySlug: async () => null },
  });
  await assert.rejects(
    () =>
      missing.call(
        "nova_install_mcp",
        { slug: "missing" },
        { auth: agentAuth, agentSessionId: null },
      ),
    hasCode("NOT_FOUND"),
  );

  const disabled = tools({
    sessions: {
      getManagedMcpBySlug: async () =>
        mcp({ status: "disabled", slug: "disabled" }),
    },
  });
  await assert.rejects(
    () =>
      disabled.call(
        "nova_install_mcp",
        { slug: "disabled" },
        { auth: agentAuth, agentSessionId: null },
      ),
    hasCode("NOT_FOUND"),
  );
});

test("nova_uninstall_mcp reports whether an installation was removed", async () => {
  let principal: string | null = null;
  const clientTools = tools({
    sessions: {
      uninstallManagedMcp: async (input) => {
        principal = input.principal.id;
        return input.slug === "calendar";
      },
    },
  });

  const removed = payload(
    await clientTools.call(
      "nova_uninstall_mcp",
      { slug: "calendar" },
      { auth: authContext, agentSessionId: null },
    ),
  );
  assert.equal(removed.removed, true);
  assert.equal(principal, authContext.principal.id);

  const absent = payload(
    await clientTools.call(
      "nova_uninstall_mcp",
      { slug: "other" },
      { auth: authContext, agentSessionId: null },
    ),
  );
  assert.equal(absent.removed, false);
});

test("MCP catalog tools require the current request identity", async () => {
  const clientTools = tools();
  for (const name of [
    "nova_list_mcps",
    "nova_install_mcp",
    "nova_uninstall_mcp",
    "nova_list_mcp_tools",
    "nova_call_mcp_tool",
  ]) {
    await assert.rejects(
      () => clientTools.call(name, {}, { auth: null, agentSessionId: null }),
      hasCode("AUTH_REQUIRED"),
    );
  }
});

test("tool discovery and calls use the authenticated managed MCP invoker", async () => {
  const seen: {
    auth?: AuthContext;
    listSlug?: string;
    call?: { slug: string; tool: string; args: Record<string, unknown> };
  } = {};
  const invoker: ManagedMcpToolInvoker = {
    listTools: async (slug) => {
      seen.listSlug = slug;
      return [{ name: "get_timetable", inputSchema: { type: "object" } }];
    },
    callTool: async (slug, tool, args) => {
      seen.call = { slug, tool, args };
      return {
        content: [
          { type: "text", text: "ok" },
          { type: "image", data: "image-data", mimeType: "image/png" },
        ],
        structuredContent: { schema: "nju.academic.timetable" },
        isError: true,
      };
    },
  };
  const clientTools = tools({
    createInvoker: (auth) => {
      seen.auth = auth;
      return invoker;
    },
  });

  const listed = payload(
    await clientTools.call(
      "nova_list_mcp_tools",
      { slug: "nju-timetable" },
      { auth: authContext, agentSessionId: null },
    ),
  );
  assert.equal(seen.auth, authContext);
  assert.equal(seen.listSlug, "nju-timetable");
  assert.deepEqual(listed, {
    slug: "nju-timetable",
    tools: [{ name: "get_timetable", inputSchema: { type: "object" } }],
  });

  const called = await clientTools.call(
    "nova_call_mcp_tool",
    {
      slug: "nju-timetable",
      tool: "get_timetable",
      arguments: { term: "2026-2027-1" },
    },
    { auth: authContext, agentSessionId: null },
  );
  assert.deepEqual(seen.call, {
    slug: "nju-timetable",
    tool: "get_timetable",
    args: { term: "2026-2027-1" },
  });
  assert.deepEqual(called, {
    content: [
      { type: "text", text: "ok" },
      { type: "image", data: "image-data", mimeType: "image/png" },
    ],
    structuredContent: { schema: "nju.academic.timetable" },
    isError: true,
  });

  await assert.rejects(
    () =>
      tools().call(
        "nova_call_mcp_tool",
        {
          slug: "nju-timetable",
          tool: "get_timetable",
          arguments: ["2026-2027-1"],
        },
        { auth: authContext, agentSessionId: null },
      ),
    hasCode("INVALID_INPUT"),
  );
});

function invokerSessions(
  fileToken: string | null = null,
): SessionServiceType {
  return {
    getManagedMcpBySlug: async () => mcp(),
    authorizeManagedMcp: async () => ({
      installation: installed(),
      session: { ...njuSession, castgcEnvelope: "unused" },
    }),
    assertion: async () => ({
      assertion: "assertion-jwt",
      expiresAt: clock.now(),
      audience: "calendar",
      scopes: ["nju-academic:read"],
      keyId: keyRing.assertionKeyId,
    }),
    issueDataToken: async () => ({
      token: "data-token",
      expiresAt: clock.now(),
    }),
    issueFileToken: async () =>
      fileToken ? { token: fileToken, expiresAt: clock.now() } : null,
  } as unknown as SessionServiceType;
}

interface UpstreamCall {
  body: Record<string, unknown>;
  headers: Headers;
}

test("managed invoker initializes upstream before listing tools", async () => {
  const calls: UpstreamCall[] = [];
  const fetchImpl: typeof fetch = async (_input, init) => {
    if (init?.method === "DELETE") return new Response(null, { status: 202 });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ body, headers: new Headers(init?.headers) });
    if (body.method === "initialize") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "calendar", version: "1.0.0" },
          },
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "mcp-session-id": "upstream-session",
          },
        },
      );
    }
    if (body.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    if (body.method === "tools/list") {
      return Response.json({
        jsonrpc: "2.0",
        id: body.id,
        result: { tools: [{ name: "get_timetable" }] },
      });
    }
    throw new Error(`unexpected method ${String(body.method)}`);
  };
  const invoker = new HttpManagedMcpToolInvoker({
    sessions: invokerSessions(),
    auth: authContext,
    logger: createSilentLogger(),
    fetch: fetchImpl,
  });

  const result = await invoker.listTools("calendar");
  assert.deepEqual(result, [{ name: "get_timetable" }]);
  assert.deepEqual(
    calls.map((call) => call.body.method),
    ["initialize", "notifications/initialized", "tools/list"],
  );
  assert.equal(calls[0]?.headers.get("authorization"), "Bearer assertion-jwt");
  assert.equal(calls[0]?.headers.get("x-nova-data-token"), "data-token");
  assert.equal(calls[0]?.headers.get("x-nova-file-token"), null);
  assert.equal(calls[0]?.headers.get("x-nova-mcp-slug"), "calendar");
  assert.equal(calls[0]?.headers.get("cookie"), null);
  assert.equal(calls[0]?.headers.get("mcp-session-id"), null);
  assert.equal(calls[1]?.headers.get("mcp-session-id"), "upstream-session");
  assert.equal(calls[2]?.headers.get("mcp-session-id"), "upstream-session");
});

test("managed invoker forwards X-Nova-File-Token when issued", async () => {
  const calls: UpstreamCall[] = [];
  const fetchImpl: typeof fetch = async (_input, init) => {
    if (init?.method === "DELETE") return new Response(null, { status: 202 });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ body, headers: new Headers(init?.headers) });
    if (body.method === "initialize") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "calendar", version: "1.0.0" },
          },
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "mcp-session-id": "upstream-session",
          },
        },
      );
    }
    if (body.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    if (body.method === "tools/list") {
      return Response.json({
        jsonrpc: "2.0",
        id: body.id,
        result: { tools: [] },
      });
    }
    throw new Error(`unexpected method ${String(body.method)}`);
  };
  const invoker = new HttpManagedMcpToolInvoker({
    sessions: invokerSessions("file-token"),
    auth: authContext,
    logger: createSilentLogger(),
    fetch: fetchImpl,
  });

  await invoker.listTools("calendar");

  assert.equal(calls[0]?.headers.get("x-nova-file-token"), "file-token");
  assert.equal(calls[0]?.headers.get("x-nova-data-token"), "data-token");
});

test("managed invoker parses SSE tool results and preserves error flags", async () => {
  const calls: UpstreamCall[] = [];
  const fetchImpl: typeof fetch = async (_input, init) => {
    if (init?.method === "DELETE") return new Response(null, { status: 202 });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ body, headers: new Headers(init?.headers) });
    if (body.method === "initialize") {
      return Response.json({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "calendar", version: "1.0.0" },
        },
      });
    }
    if (body.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    if (body.method === "tools/call") {
      const progress = JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/progress",
        params: { progress: 1 },
      });
      const result = JSON.stringify({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          content: [{ type: "text", text: "bad term" }],
          structuredContent: { schema: "nju.academic.timetable" },
          isError: true,
        },
      });
      return new Response(
        `event: message\ndata: ${progress}\n\nevent: message\ndata: ${result}\n\n`,
        {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        },
      );
    }
    throw new Error(`unexpected method ${String(body.method)}`);
  };
  const invoker = new HttpManagedMcpToolInvoker({
    sessions: invokerSessions(),
    auth: authContext,
    logger: createSilentLogger(),
    fetch: fetchImpl,
  });

  const result = await invoker.callTool("calendar", "get_timetable", {
    term: "2026-2027-1",
  });
  assert.deepEqual(result, {
    content: [{ type: "text", text: "bad term" }],
    structuredContent: { schema: "nju.academic.timetable" },
    isError: true,
  });
  const call = calls.find((entry) => entry.body.method === "tools/call");
  assert.deepEqual(call?.body.params, {
    name: "get_timetable",
    arguments: { term: "2026-2027-1" },
  });
});

test("managed invoker maps upstream access denial to ACCESS_DENIED", async () => {
  const fetchImpl: typeof fetch = async (_input, init) => {
    if (init?.method === "DELETE") return new Response(null, { status: 202 });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (body.method === "initialize") {
      return Response.json({
        jsonrpc: "2.0",
        id: body.id,
        result: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          serverInfo: { name: "calendar", version: "1.0.0" },
        },
      });
    }
    if (body.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    return new Response("forbidden", { status: 403 });
  };
  const invoker = new HttpManagedMcpToolInvoker({
    sessions: invokerSessions(),
    auth: authContext,
    logger: createSilentLogger(),
    fetch: fetchImpl,
  });

  await assert.rejects(
    () => invoker.listTools("calendar"),
    hasCode("ACCESS_DENIED"),
  );
});
