import assert from "node:assert/strict";
import test from "node:test";
import {
  AppError,
  BROWSER_LOGIN_HANDOFF_TOOL,
  BROWSER_SCOPE,
  createKeyRing,
  createLogger,
  createSilentLogger,
  encryptSecret,
  loadConfig,
  parseBrowserLoginMarker,
  validateBrowserServiceUrl,
  type Agent,
  type AuthContext,
  type ManagedMcp,
  type ManagedMcpInstallation,
} from "../src/core/api.js";
import {
  NjuCasClient,
  SessionService,
  type SessionService as SessionServiceType,
} from "../src/auth/api.js";
import {
  BrowserLoginService,
  McpTools,
  type ManagedMcpToolInvoker,
  type McpToolResult,
} from "../src/mcp/api.js";
import type { Store } from "../src/persistence/api.js";
import { authContext, boxProvisioner, njuSession, user } from "./helpers.js";

const now = new Date("2026-01-01T00:00:00Z");
const keyRing = createKeyRing(Buffer.alloc(32, 10));
const serviceUrl = "https://ehall.nju.edu.cn/cas/callback?next=%2Fhome";
const loginUrl =
  "https://ehall.nju.edu.cn/cas/callback?next=%2Fhome&ticket=ST-secret";

function isCode(code: string) {
  return (error: unknown) => error instanceof AppError && error.code === code;
}

function browserMcp(overrides: Partial<ManagedMcp> = {}): ManagedMcp {
  return {
    id: "mcp-browser",
    slug: "browser",
    name: "Browser",
    audience: "nova-browser-upstream",
    upstreamUrl: "https://headless.example/mcp",
    description: "",
    allowedScopes: [BROWSER_SCOPE],
    requiredAttributes: {},
    status: "published",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function browserInstallation(
  overrides: Partial<ManagedMcpInstallation> = {},
): ManagedMcpInstallation {
  return {
    id: "installation-browser",
    userId: user.id,
    principalKind: "agent",
    principalId: "agent-1",
    managedMcpId: "mcp-browser",
    scopes: [BROWSER_SCOPE],
    createdAt: now,
    revokedAt: null,
    ...overrides,
  };
}

function agentContext(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    ...authContext,
    principal: { kind: "agent", id: "agent-1" },
    agentId: "agent-1",
    scopes: [],
    ...overrides,
  };
}

function markerResult(overrides: Record<string, unknown> = {}) {
  return {
    content: [{ type: "text", text: "provider result" }],
    structuredContent: {
      novaBrowserLogin: {
        version: 1,
        sessionId: "browser-session-1",
        serviceUrl,
        ...overrides,
      },
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert.fail("condition was not reached");
}

function sessionServiceFixture() {
  const state = {
    installation: browserInstallation(),
    active: true,
    upserts: 0,
    casCalls: 0,
  };
  const mcp = browserMcp();
  const agent: Agent = {
    id: "agent-1",
    userId: user.id,
    clientName: "test-agent",
    createdAt: now,
  };
  const store = {
    getManagedMcpBySlug: async () => mcp,
    getManagedMcpById: async () => mcp,
    findAgentById: async () => agent,
    findUserById: async () => user,
    upsertInstallation: async (input: {
      userId: string;
      principal: { kind: "agent" | "oauth_client"; id: string };
      managedMcpId: string;
      scopes: string[];
    }) => {
      state.upserts += 1;
      state.installation = {
        ...state.installation,
        userId: input.userId,
        principalKind: input.principal.kind,
        principalId: input.principal.id,
        managedMcpId: input.managedMcpId,
        scopes: input.scopes,
      };
      return state.installation;
    },
    getInstallation: async () => state.installation,
    requireActiveNjuSession: async () => {
      if (!state.active) {
        throw new AppError("NO_ACTIVE_SESSION", "expired");
      }
      return {
        ...njuSession,
        castgcEnvelope: encryptSecret(
          keyRing.castgc,
          "TGT-test",
          njuSession.id,
        ),
      };
    },
    userHasOAuthClient: async () => true,
  } as unknown as Store;
  const cas = {
    login: async () => {
      throw new Error("unused");
    },
    check: async () => {
      throw new Error("unused");
    },
    issueServiceTicket: async (_castgc: string, requested: string) => {
      state.casCalls += 1;
      return { loginUrl: `${requested}&ticket=ST-1` };
    },
  };
  const sessions = new SessionService({
    store,
    cas,
    keyRing,
    clock: { now: () => now },
    logger: createSilentLogger(),
    assertionIssuer: "https://nova.example",
    assertionTtlSeconds: 300,
    dataTokenTtlSeconds: 90,
    agentSessionTtlSeconds: 3_600,
    boxProvisioner,
  });
  return { sessions, state, mcp };
}

type HandoffImpl = (
  slug: string,
  tool: string,
  args: Record<string, unknown>,
) => Promise<McpToolResult>;

function handoffFixture(options: {
  handoff?: McpToolResult | HandoffImpl;
  ticketError?: unknown;
  logger?: ReturnType<typeof createLogger>;
} = {}) {
  const mcp = browserMcp();
  const install = browserInstallation();
  const calls = {
    authorize: 0,
    tickets: [] as string[],
    handoffs: [] as Array<{
      slug: string;
      tool: string;
      args: Record<string, unknown>;
    }>,
  };
  let handoff: McpToolResult | HandoffImpl = options.handoff ?? {
    content: [{ type: "text", text: "ignored provider content" }],
    structuredContent: { status: "completed" },
  };
  const sessions = {
    getManagedMcpBySlug: async () => mcp,
    authorizeBrowserLogin: async () => {
      calls.authorize += 1;
      return {
        installation: install,
        session: { ...njuSession, castgcEnvelope: "unused" },
      };
    },
    freshContextForPrincipal: async () => agentContext(),
    issueBrowserServiceTicket: async (
      _context: AuthContext,
      _mcp: ManagedMcp,
      requestedServiceUrl: string,
    ) => {
      calls.tickets.push(requestedServiceUrl);
      if (options.ticketError) throw options.ticketError;
      return { loginUrl };
    },
  } as unknown as SessionServiceType;
  const service = new BrowserLoginService({
    sessions,
    logger: options.logger ?? createSilentLogger(),
    handoffTimeoutMs: 5_000,
    createInvoker: () =>
      ({
        listTools: async () => [],
        callTool: async (
          slug: string,
          tool: string,
          args: Record<string, unknown>,
        ) => {
          calls.handoffs.push({ slug, tool, args: { ...args } });
          return typeof handoff === "function"
            ? handoff(slug, tool, args)
            : handoff;
        },
      }),
  });
  return {
    service,
    sessions,
    mcp,
    install,
    calls,
    setHandoff(value: McpToolResult | HandoffImpl) {
      handoff = value;
    },
  };
}

test("browser service URLs are strict HTTPS targets without a pre-existing ticket", () => {
  const valid = validateBrowserServiceUrl(serviceUrl);
  assert.equal(valid.origin, "https://ehall.nju.edu.cn");
  assert.deepEqual(
    parseBrowserLoginMarker({
      version: 1,
      sessionId: "browser-session-1",
      serviceUrl,
    }),
    {
      version: 1,
      sessionId: "browser-session-1",
      serviceUrl,
      origin: "https://ehall.nju.edu.cn",
    },
  );
  assert.equal(
    parseBrowserLoginMarker({
      version: 1,
      sessionId: "browser-session-1",
      serviceUrl: "https://ehall.nju.edu.cn",
    }).serviceUrl,
    "https://ehall.nju.edu.cn",
  );

  for (const unsafe of [
    "http://ehall.nju.edu.cn/cas/callback",
    "https://user:pass@ehall.nju.edu.cn/cas/callback",
    "https://ehall.nju.edu.cn/cas/callback#fragment",
    "https://127.0.0.1/cas/callback",
    "https://[::1]/cas/callback",
    "https://[::ffff:127.0.0.1]/cas/callback",
    "https://[2001::1]/cas/callback",
    "https://[2002:7f00:1::]/cas/callback",
    "https://localhost/cas/callback",
    "https://ehall.nju.edu.cn/cas/callback?ticket=ST-existing",
    " https://ehall.nju.edu.cn/cas/callback",
    "https://ehall.nju.edu.cn/cas/callback\n",
    "https://" + "a".repeat(4090) + ".example/callback",
  ]) {
    assert.throws(
      () => validateBrowserServiceUrl(unsafe),
      isCode("INVALID_INPUT"),
    );
  }
  assert.throws(
    () =>
      parseBrowserLoginMarker({
        version: 1,
        sessionId: "bad session",
        serviceUrl,
      }),
    isCode("INVALID_INPUT"),
  );
});

test("browser login configuration only carries the handoff timeout", () => {
  const config = loadConfig({
    NOVA_MASTER_KEY: Buffer.alloc(32, 9).toString("base64"),
    NOVA_DATABASE_URL: "postgres://unused",
    NOVA_BROWSER_ENABLED: "true",
    NOVA_BROWSER_HANDOFF_TIMEOUT_MS: "15000",
  });
  assert.deepEqual(config.browser, { handoffTimeoutMs: 15_000 });
  const defaults = loadConfig({
    NOVA_MASTER_KEY: Buffer.alloc(32, 9).toString("base64"),
    NOVA_DATABASE_URL: "postgres://unused",
    NOVA_BROWSER_ENABLED: "true",
  });
  assert.equal(defaults.browser?.handoffTimeoutMs, 35_000);
});

test("CAS issues a ticket bound to the exact service URL", async () => {
  const requests: Array<{ url: URL; cookie: string | null }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof URL ? input.toString() : input);
    const headers = new Headers(init?.headers);
    requests.push({ url, cookie: headers.get("cookie") });
    if (url.pathname !== "/authserver/login") {
      throw new Error(`unexpected CAS request ${url.pathname}`);
    }
    return new Response(null, {
      status: 302,
      headers: { location: `${serviceUrl}&ticket=ST-1` },
    });
  };
  const cas = new NjuCasClient({
    baseUrl: new URL("https://authserver.nju.edu.cn"),
    serviceUrl: "https://authserver.nju.edu.cn/authserver/a",
    timeoutMs: 1_000,
    logger: createSilentLogger(),
    fetch: fetchImpl,
  });
  const issued = await cas.issueServiceTicket("TGT-test", serviceUrl);
  assert.equal(issued.loginUrl, `${serviceUrl}&ticket=ST-1`);
  assert.equal(requests[0]?.url.searchParams.get("service"), serviceUrl);
  assert.match(requests[0]?.cookie ?? "", /CASTGC=TGT-test/);
});

test("CAS preserves the submitted service URL spelling in the login handoff", async () => {
  const service = "https://ehall.nju.edu.cn";
  const requests: URL[] = [];
  const cas = new NjuCasClient({
    baseUrl: new URL("https://authserver.nju.edu.cn"),
    serviceUrl: "https://authserver.nju.edu.cn/authserver/a",
    timeoutMs: 1_000,
    logger: createSilentLogger(),
    fetch: async (input) => {
      requests.push(new URL(input instanceof URL ? input.toString() : input));
      return new Response(null, {
        status: 302,
        headers: {
          location: "https://ehall.nju.edu.cn/?ticket=ST-1",
        },
      });
    },
  });

  const issued = await cas.issueServiceTicket("TGT-test", service);
  assert.equal(issued.loginUrl, "https://ehall.nju.edu.cn?ticket=ST-1");
  assert.equal(requests[0]?.searchParams.get("service"), service);
});

test("SessionService requires risk acknowledgement for browser-scoped installations", async () => {
  const fixture = sessionServiceFixture();

  await assert.rejects(
    () =>
      fixture.sessions.installManagedMcp({
        userId: user.id,
        principal: { kind: "agent", id: "agent-1" },
        slug: "browser",
        scopes: [BROWSER_SCOPE],
      }),
    isCode("ACCESS_DENIED"),
  );
  assert.equal(fixture.state.upserts, 0);
  await fixture.sessions.installManagedMcp({
    userId: user.id,
    principal: { kind: "agent", id: "agent-1" },
    slug: "browser",
    scopes: [BROWSER_SCOPE],
    riskAcknowledged: true,
  });
  assert.equal(fixture.state.upserts, 1);
});

test("SessionService rechecks active session and installation before every ticket", async () => {
  const fixture = sessionServiceFixture();
  const issued = await fixture.sessions.issueBrowserServiceTicket(
    agentContext(),
    fixture.mcp,
    serviceUrl,
  );
  assert.equal(issued.loginUrl, `${serviceUrl}&ticket=ST-1`);
  assert.equal(fixture.state.casCalls, 1);

  fixture.state.installation = {
    ...fixture.state.installation,
    revokedAt: now,
  };
  await assert.rejects(
    () =>
      fixture.sessions.issueBrowserServiceTicket(
        agentContext(),
        fixture.mcp,
        serviceUrl,
      ),
    isCode("ACCESS_DENIED"),
  );

  fixture.state.installation = {
    ...fixture.state.installation,
    revokedAt: null,
  };
  fixture.state.active = false;
  await assert.rejects(
    () =>
      fixture.sessions.issueBrowserServiceTicket(
        agentContext(),
        fixture.mcp,
        serviceUrl,
      ),
    isCode("NO_ACTIVE_SESSION"),
  );
  assert.equal(fixture.state.casCalls, 1);

  fixture.state.active = true;
  await assert.rejects(
    () =>
      fixture.sessions.issueBrowserServiceTicket(
        agentContext(),
        fixture.mcp,
        "https://127.0.0.1/callback",
      ),
    isCode("INVALID_INPUT"),
  );
  assert.equal(fixture.state.casCalls, 1);
});

test("provider marker completes the handoff synchronously without confirmation", async () => {
  const logs: string[] = [];
  const fixture = handoffFixture({
    logger: createLogger((line) => logs.push(line)),
  });
  const outcome = await fixture.service.handleProviderResult(
    agentContext(),
    "browser",
    markerResult(),
  );

  assert.deepEqual(outcome, { status: "completed" });
  assert.deepEqual(fixture.calls.tickets, [serviceUrl]);
  assert.equal(fixture.calls.authorize, 1);
  assert.deepEqual(fixture.calls.handoffs, [
    {
      slug: "browser",
      tool: BROWSER_LOGIN_HANDOFF_TOOL,
      args: {
        sessionId: "browser-session-1",
        serviceUrl,
        loginUrl,
      },
    },
  ]);
  assert.equal(JSON.stringify(outcome).includes("ST-secret"), false);
  const renderedLogs = logs.join("\n");
  assert.equal(renderedLogs.includes(serviceUrl), false);
  assert.equal(renderedLogs.includes(loginUrl), false);
  assert.equal(renderedLogs.includes("ST-secret"), false);
});

test("sequential identical logins issue new tickets without an approval cache", async () => {
  const fixture = handoffFixture();
  const first = await fixture.service.handleProviderResult(
    agentContext(),
    "browser",
    markerResult(),
  );
  const second = await fixture.service.handleProviderResult(
    agentContext(),
    "browser",
    markerResult(),
  );

  assert.deepEqual(first, { status: "completed" });
  assert.deepEqual(second, { status: "completed" });
  assert.equal(fixture.calls.tickets.length, 2);
  assert.equal(fixture.calls.handoffs.length, 2);
});

test("only identical in-flight handoffs are coalesced", async () => {
  const gate = deferred<McpToolResult>();
  const fixture = handoffFixture({
    handoff: async () => gate.promise,
  });
  const first = fixture.service.handleProviderResult(
    agentContext(),
    "browser",
    markerResult(),
  );
  const second = fixture.service.handleProviderResult(
    agentContext(),
    "browser",
    markerResult(),
  );
  await waitUntil(() => fixture.calls.handoffs.length === 1);
  assert.equal(fixture.calls.tickets.length, 1);
  assert.equal(fixture.calls.authorize, 2);

  gate.resolve({
    content: [{ type: "text", text: "done" }],
    structuredContent: { status: "completed" },
  });
  assert.deepEqual(await first, { status: "completed" });
  assert.deepEqual(await second, { status: "completed" });
  assert.equal(fixture.calls.handoffs.length, 1);

  fixture.setHandoff({
    content: [{ type: "text", text: "done again" }],
    structuredContent: { status: "completed" },
  });
  await fixture.service.handleProviderResult(
    agentContext(),
    "browser",
    markerResult(),
  );
  assert.equal(fixture.calls.handoffs.length, 2);
});

test("different browser sessions and service targets do not share handoffs", async () => {
  const fixture = handoffFixture();
  const otherService = "https://other.nju.edu.cn/callback";
  await Promise.all([
    fixture.service.handleProviderResult(
      agentContext(),
      "browser",
      markerResult(),
    ),
    fixture.service.handleProviderResult(
      agentContext(),
      "browser",
      markerResult({ sessionId: "browser-session-2" }),
    ),
    fixture.service.handleProviderResult(
      agentContext(),
      "browser",
      markerResult({ serviceUrl: otherService }),
    ),
  ]);

  assert.deepEqual(fixture.calls.tickets.sort(), [
    otherService,
    serviceUrl,
    serviceUrl,
  ].sort());
  assert.equal(fixture.calls.handoffs.length, 3);
});

test("requires_human reasons are sanitized and upstream failures stay stable", async () => {
  const human = handoffFixture({
    handoff: {
      content: [{ type: "text", text: "ignored" }],
      structuredContent: {
        status: "requires_human",
        reason: `需要验证码 https://authserver.nju.edu.cn/login ticket=ST-secret ${"x".repeat(300)}`,
      },
    },
  });
  const result = await human.service.handleProviderResult(
    agentContext(),
    "browser",
    markerResult(),
  );
  assert.equal(result?.status, "requires_human");
  assert.ok(result?.reason);
  assert.equal(result.reason.includes("ST-secret"), false);
  assert.equal(result.reason.includes("https://"), false);
  assert.ok(result.reason.length <= 200);

  const upstreamError = handoffFixture({
    handoff: {
      content: [{ type: "text", text: "failed" }],
      isError: true,
    },
  });
  await assert.rejects(
    () =>
      upstreamError.service.handleProviderResult(
        agentContext(),
        "browser",
        markerResult(),
      ),
    isCode("UPSTREAM_UNAVAILABLE"),
  );

  const malformed = handoffFixture({
    handoff: {
      content: [{ type: "text", text: "unexpected" }],
      structuredContent: { status: "pending_approval" },
    },
  });
  await assert.rejects(
    () =>
      malformed.service.handleProviderResult(
        agentContext(),
        "browser",
        markerResult(),
      ),
    isCode("UPSTREAM_UNAVAILABLE"),
  );

  const failedTicket = handoffFixture({
    ticketError: new AppError("NO_ACTIVE_SESSION", "expired"),
  });
  await assert.rejects(
    () =>
      failedTicket.service.handleProviderResult(
        agentContext(),
        "browser",
        markerResult(),
      ),
    isCode("NO_ACTIVE_SESSION"),
  );
  assert.equal(failedTicket.calls.handoffs.length, 0);
});

test("nova_call_mcp_tool completes handoff in the original call and hides privileged tools", async () => {
  const fixture = handoffFixture();
  const providerInvoker: ManagedMcpToolInvoker = {
    listTools: async () => [
      { name: "browser_observe" },
      { name: BROWSER_LOGIN_HANDOFF_TOOL },
    ],
    callTool: async () => markerResult(),
  };
  const tools = new McpTools(fixture.sessions, createSilentLogger(), {
    browserLogin: fixture.service,
    createInvoker: () => providerInvoker,
  });

  assert.equal(
    tools.list().some((tool) => tool.name === "nova_browser_login_status"),
    false,
  );
  const listed = await tools.call(
    "nova_list_mcp_tools",
    { slug: "browser" },
    { auth: agentContext(), agentSessionId: null },
  );
  const listedTools = (
    listed.structuredContent as { tools: Array<{ name: string }> }
  ).tools;
  assert.deepEqual(
    listedTools.map((tool) => tool.name),
    ["browser_observe"],
  );

  const intercepted = await tools.call(
    "nova_call_mcp_tool",
    {
      slug: "browser",
      tool: "browser_observe",
      arguments: {},
    },
    { auth: agentContext(), agentSessionId: null },
  );
  assert.deepEqual(intercepted.structuredContent, {
    status: "completed",
    mcp: "browser",
  });
  assert.equal(
    Object.prototype.hasOwnProperty.call(
      intercepted.structuredContent ?? {},
      "novaBrowserLogin",
    ),
    false,
  );
  assert.equal(fixture.calls.handoffs.length, 1);

  await assert.rejects(
    () =>
      tools.call(
        "nova_call_mcp_tool",
        {
          slug: "browser",
          tool: BROWSER_LOGIN_HANDOFF_TOOL,
          arguments: {},
        },
        { auth: agentContext(), agentSessionId: null },
      ),
    isCode("ACCESS_DENIED"),
  );
  await assert.rejects(
    () =>
      tools.call(
        "nova_browser_login_status",
        { requestId: "request-1" },
        { auth: agentContext(), agentSessionId: null },
      ),
    isCode("INVALID_INPUT"),
  );
});

test("requires_human returns a normal tool result without exposing handoff data", async () => {
  const fixture = handoffFixture({
    handoff: {
      content: [{ type: "text", text: "ignored" }],
      structuredContent: {
        status: "requires_human",
        reason: "目标页面仍需本人输入验证码。",
      },
    },
  });
  const providerInvoker: ManagedMcpToolInvoker = {
    listTools: async () => [],
    callTool: async () => markerResult(),
  };
  const tools = new McpTools(fixture.sessions, createSilentLogger(), {
    browserLogin: fixture.service,
    createInvoker: () => providerInvoker,
  });
  const result = await tools.call(
    "nova_call_mcp_tool",
    { slug: "browser", tool: "browser_observe", arguments: {} },
    { auth: agentContext(), agentSessionId: null },
  );

  assert.deepEqual(result.structuredContent, {
    status: "requires_human",
    mcp: "browser",
    reason: "目标页面仍需本人输入验证码。",
  });
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(serviceUrl), false);
  assert.equal(serialized.includes(loginUrl), false);
  assert.equal(serialized.includes("novaBrowserLogin"), false);
});

test("malformed reserved markers never pass through to the Agent", async () => {
  const fixture = handoffFixture();
  const invoker: ManagedMcpToolInvoker = {
    listTools: async () => [],
    callTool: async () =>
      markerResult({ serviceUrl: "http://127.0.0.1/callback" }),
  };
  const tools = new McpTools(fixture.sessions, createSilentLogger(), {
    browserLogin: fixture.service,
    createInvoker: () => invoker,
  });
  await assert.rejects(
    () =>
      tools.call(
        "nova_call_mcp_tool",
        { slug: "browser", tool: "browser_observe", arguments: {} },
        { auth: agentContext(), agentSessionId: null },
      ),
    isCode("INVALID_INPUT"),
  );
  assert.equal(fixture.calls.handoffs.length, 0);

  const disabled = new McpTools(
    fixture.sessions,
    createSilentLogger(),
    { createInvoker: () => invoker },
  );
  await assert.rejects(
    () =>
      disabled.call(
        "nova_call_mcp_tool",
        { slug: "browser", tool: "browser_observe", arguments: {} },
        { auth: agentContext(), agentSessionId: null },
      ),
    isCode("INVALID_INPUT"),
  );
});
