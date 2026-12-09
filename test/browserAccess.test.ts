import assert from "node:assert/strict";
import test from "node:test";
import {
  AppError,
  BROWSER_SCOPE,
  createKeyRing,
  createSilentLogger,
  signJwt,
  type AuditPort,
  type BrowserSessionAccess,
  type BrowserSessionGrant,
  type ManagedMcp,
} from "../src/core/api.js";
import {
  BrowserService,
  mapBrowserServiceCode,
  verifyBrowserToken,
  type BrowserAction,
  type BrowserClient,
  type BrowserCreateSessionInput,
} from "../src/browser/api.js";
import { SessionService } from "../src/auth/api.js";
import type { Store } from "../src/persistence/api.js";
import { authContext, installation, user } from "./helpers.js";

const keyRing = createKeyRing(Buffer.alloc(32, 11));
const issuer = "https://nova.example";
const browserAuthContext = {
  ...authContext,
  scopes: [BROWSER_SCOPE],
};

function mcp(slug = "nju-browser"): ManagedMcp {
  return {
    id: installation.managedMcpId,
    slug,
    name: "Browser",
    audience: "nju-browser",
    upstreamUrl: "https://browser-mcp.example/mcp",
    description: "",
    allowedScopes: [BROWSER_SCOPE],
    requiredAttributes: {},
    status: "published",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
  };
}

function grant(managedMcp = mcp()): BrowserSessionGrant {
  return {
    userId: user.id,
    principal: authContext.principal,
    managedMcp,
    installation: {
      ...installation,
      scopes: [BROWSER_SCOPE],
    },
    session: {
      id: "22222222-2222-4222-8222-222222222222",
      userId: user.id,
      castgcEnvelope: "unused",
      status: "active",
      authTime: new Date("2026-01-01T00:00:00Z"),
      lastCheckedAt: new Date("2026-01-01T00:00:00Z"),
      createdAt: new Date("2026-01-01T00:00:00Z"),
    },
    scopes: [BROWSER_SCOPE],
    castgc: "castgc-secret",
  };
}

function setup(options: {
  access?: BrowserSessionAccess;
  action?: BrowserAction extends never ? never : Awaited<ReturnType<BrowserClient["action"]>>;
  blockAction?: Promise<void>;
  maxResponseBytes?: number;
} = {}) {
  let now = new Date("2026-12-09T10:00:00Z");
  const clock = { now: () => now };
  const audit: Parameters<AuditPort["recordAudit"]>[0][] = [];
  const calls: {
    create?: BrowserCreateSessionInput;
    actions: BrowserAction[];
    close: Array<{ sessionId: string; reason: string }>;
    heartbeat: string[];
  } = { actions: [], close: [], heartbeat: [] };
  let currentGrant = grant();
  const access: BrowserSessionAccess = {
    authorize: async () => {
      if (options.access) return options.access.authorize({
        userId: user.id,
        principal: authContext.principal,
        managedMcpId: mcp().id,
        installationId: installation.id,
        scopes: [BROWSER_SCOPE],
      });
      if (currentGrant.managedMcp.id !== installation.managedMcpId) {
        throw new AppError("ACCESS_DENIED", "安装已撤销。");
      }
      return currentGrant;
    },
  };
  const client: BrowserClient = {
    create: async (input) => {
      calls.create = input;
      return { expiresAt: new Date(now.getTime() + 15 * 60 * 1000) };
    },
    action: async (_sessionId, action) => {
      calls.actions.push(action);
      await options.blockAction;
      return (
        options.action ?? {
          url: "https://ehall.example/app",
          title: "课表",
          html: "<html>ok</html>",
          elements: [
            {
              ref: "e1",
              role: "button",
              name: "查询",
              tag: "button",
              disabled: false,
            },
          ],
          network: [
            {
              origin: "https://ehall.example",
              method: "GET",
              path: "/app",
              status: 200,
            },
          ],
        }
      );
    },
    heartbeat: async (sessionId) => {
      calls.heartbeat.push(sessionId);
    },
    close: async (sessionId, reason) => {
      calls.close.push({ sessionId, reason });
    },
  };
  const service = new BrowserService({
    enabled: true,
    mcpSlug: "nju-browser",
    allowedOrigins: ["https://ehall.example"],
    authOrigin: "https://auth.example",
    keyRing,
    clock,
    logger: createSilentLogger(),
    access,
    client,
    audit: {
      recordAudit: async (event) => {
        audit.push(event);
      },
    },
    assertionIssuer: issuer,
    tokenTtlSeconds: 120,
    sessionTtlSeconds: 900,
    idleTtlSeconds: 180,
    heartbeatSeconds: 30,
    reaperIntervalMs: 15_000,
    maxActions: 100,
    maxResponseBytes: options.maxResponseBytes ?? 4 * 1024 * 1024,
    maxConcurrentSessions: 8,
  });
  return {
    service,
    calls,
    audit,
    clock,
    advance(milliseconds: number) {
      now = new Date(now.getTime() + milliseconds);
    },
    setGrant(value: BrowserSessionGrant) {
      currentGrant = value;
    },
  };
}

async function tokenFor(service: BrowserService): Promise<string> {
  const issued = await service.issue(browserAuthContext, mcp(), {
    ...installation,
    scopes: [BROWSER_SCOPE],
  });
  assert.ok(issued);
  return issued.token;
}

test("browser token is audience-bound and only issued for the dedicated MCP", async () => {
  const { service } = setup();
  assert.equal(
    await service.issue(authContext, mcp(), {
      ...installation,
      scopes: [BROWSER_SCOPE],
    }),
    null,
  );
  assert.equal(
    await service.issue(authContext, mcp("calendar"), {
      ...installation,
      scopes: [BROWSER_SCOPE],
    }),
    null,
  );
  const agentToken = await service.issue(
    {
      ...authContext,
      principal: { kind: "agent", id: "agent-1" },
      agentId: "agent-1",
      scopes: [],
    },
    mcp(),
    {
      ...installation,
      principalKind: "agent",
      principalId: "agent-1",
      scopes: [BROWSER_SCOPE],
    },
  );
  assert.ok(agentToken);
  const token = await tokenFor(service);
  const claims = verifyBrowserToken(token, keyRing, issuer, {
    now: () => new Date("2026-12-09T10:00:00Z"),
  });
  assert.equal(claims.userId, user.id);
  assert.equal(claims.managedMcpId, mcp().id);
  assert.equal(claims.principal.id, authContext.principal.id);
  assert.equal(
    mapBrowserServiceCode("AUTH_REQUIRED"),
    "BROWSER_UNAVAILABLE",
  );
  assert.throws(
    () =>
      verifyBrowserToken(
        signJwt(
          {
            iss: issuer,
            sub: user.id,
            aud: "nova-data",
            iat: 1,
            exp: 9_999_999_999,
            scope: BROWSER_SCOPE,
          },
          keyRing,
        ),
        keyRing,
        issuer,
        { now: () => new Date("2026-12-09T10:00:00Z") },
      ),
    (error: unknown) =>
      error instanceof AppError && error.code === "AUTH_REQUIRED",
  );
});

test("browser service creates one owned session and audits actions without secrets", async () => {
  const { service, calls, audit } = setup();
  const token = await tokenFor(service);
  const created = await service.create(token, { mode: "nju" });
  assert.match(created.sessionId, /^nbs_/);
  assert.deepEqual(created.allowedOrigins, ["https://ehall.example"]);
  assert.equal(calls.create?.castgc, "castgc-secret");
  assert.deepEqual(calls.create?.allowedOrigins, ["https://ehall.example"]);

  const result = await service.action(
    token,
    created.sessionId,
    {
      action: "fill",
      ref: "e1",
      value: "private-form-value",
    },
    "req-1",
  );
  assert.equal(result.title, "课表");
  assert.deepEqual(calls.actions[0], {
    action: "fill",
    ref: "e1",
    value: "private-form-value",
  });
  const actionAudit = audit.find((event) => event.event === "browser_action");
  assert.ok(actionAudit);
  assert.doesNotMatch(
    JSON.stringify(actionAudit),
    /castgc-secret|private-form-value/,
  );
  assert.deepEqual(actionAudit.details?.network, [
    {
      origin: "https://ehall.example",
      method: "GET",
      path: "/app",
      status: 200,
    },
  ]);

  await service.delete(token, created.sessionId);
  assert.deepEqual(calls.close, [
    { sessionId: created.sessionId, reason: "client_closed" },
  ]);
});

test("browser service serializes concurrent actions for one session", async () => {
  let release: () => void = () => undefined;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { service, calls } = setup({ blockAction: blocked });
  const token = await tokenFor(service);
  const created = await service.create(token, { mode: "nju" });
  const first = service.action(
    token,
    created.sessionId,
    { action: "snapshot" },
    "req-1",
  );
  for (let index = 0; index < 10 && calls.actions.length === 0; index += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert.equal(calls.actions.length, 1);
  await assert.rejects(
    () =>
      service.action(
        token,
        created.sessionId,
        { action: "snapshot" },
        "req-2",
      ),
    (error: unknown) =>
      error instanceof AppError && error.code === "RATE_LIMITED",
  );
  release();
  await first;
});

test("browser actions recheck installation and reject invalid payloads", async () => {
  const { service, calls, setGrant } = setup();
  const token = await tokenFor(service);
  const created = await service.create(token, { mode: "nju" });
  await assert.rejects(
    () =>
      service.action(
        token,
        created.sessionId,
        { action: "click", ref: "../../etc/passwd" },
        "req-1",
      ),
    (error: unknown) =>
      error instanceof AppError && error.code === "INVALID_ACTION",
  );
  assert.equal(calls.actions.length, 0);

  setGrant({
    ...grant(),
    managedMcp: mcp("calendar"),
  });
  await assert.rejects(
    () =>
      service.action(
        token,
        created.sessionId,
        { action: "snapshot" },
        "req-2",
      ),
    (error: unknown) =>
      error instanceof AppError && error.code === "ACCESS_DENIED",
  );
});

test("browser sessions are closed when installation is revoked", async () => {
  const { service, calls } = setup();
  const token = await tokenFor(service);
  const created = await service.create(token, { mode: "nju" });
  await service.closeForInstallation(installation.id, "uninstalled");
  assert.deepEqual(calls.close, [
    { sessionId: created.sessionId, reason: "uninstalled" },
  ]);
});

test("browser responses over the configured limit are rejected", async () => {
  const { service } = setup({
    maxResponseBytes: 1024,
    action: {
      url: "https://ehall.example/app",
      title: "large",
      html: "x".repeat(2048),
    },
  });
  const token = await tokenFor(service);
  const created = await service.create(token, { mode: "nju" });
  await assert.rejects(
    () =>
      service.action(
        token,
        created.sessionId,
        { action: "snapshot" },
        "req-1",
      ),
    (error: unknown) =>
      error instanceof AppError && error.code === "RESPONSE_TOO_LARGE",
  );
});

test("high-risk MCP installation requires an explicit risk acknowledgement", async () => {
  let installed = false;
  const managedMcp = mcp();
  const store = {
    getManagedMcpBySlug: async () => managedMcp,
    findAgentById: async () => ({
      id: "agent-1",
      userId: user.id,
      clientName: "test",
      createdAt: new Date("2026-01-01T00:00:00Z"),
    }),
    findUserById: async () => user,
    upsertInstallation: async () => {
      installed = true;
      return { ...installation, scopes: [BROWSER_SCOPE] };
    },
  } as unknown as Store;
  const sessions = new SessionService({
    store,
    cas: {} as never,
    keyRing,
    clock: { now: () => new Date("2026-12-09T10:00:00Z") },
    logger: createSilentLogger(),
    assertionIssuer: issuer,
    assertionTtlSeconds: 300,
    dataTokenTtlSeconds: 90,
    agentSessionTtlSeconds: 3600,
    browserEnabled: true,
    browserMcpSlug: "nju-browser",
  });
  await assert.rejects(
    () =>
      sessions.installManagedMcp({
        userId: user.id,
        principal: { kind: "agent", id: "agent-1" },
        slug: managedMcp.slug,
        scopes: [BROWSER_SCOPE],
      }),
    (error: unknown) =>
      error instanceof AppError && error.code === "ACCESS_DENIED",
  );
  assert.equal(installed, false);
  await sessions.installManagedMcp({
    userId: user.id,
    principal: { kind: "agent", id: "agent-1" },
    slug: managedMcp.slug,
    scopes: [BROWSER_SCOPE],
    riskAcknowledged: true,
  });
  assert.equal(installed, true);
});

test("only the dedicated browser MCP may install the browser scope", async () => {
  const managedMcp = mcp("other-browser");
  const sessions = new SessionService({
    store: {
      getManagedMcpBySlug: async () => managedMcp,
      findAgentById: async () => ({
        id: "agent-1",
        userId: user.id,
        clientName: "test",
        createdAt: new Date("2026-01-01T00:00:00Z"),
      }),
      findUserById: async () => user,
      upsertInstallation: async () => {
        throw new Error("installation must not be written");
      },
    } as unknown as Store,
    cas: {} as never,
    keyRing,
    clock: { now: () => new Date("2026-12-09T10:00:00Z") },
    logger: createSilentLogger(),
    assertionIssuer: issuer,
    assertionTtlSeconds: 300,
    dataTokenTtlSeconds: 90,
    agentSessionTtlSeconds: 3600,
    browserEnabled: true,
    browserMcpSlug: "nju-browser",
  });
  await assert.rejects(
    () =>
      sessions.installManagedMcp({
        userId: user.id,
        principal: { kind: "agent", id: "agent-1" },
        slug: managedMcp.slug,
        scopes: [BROWSER_SCOPE],
        riskAcknowledged: true,
      }),
    (error: unknown) =>
      error instanceof AppError && error.code === "ACCESS_DENIED",
  );
});

test("browser MCP installation is rejected when browser access is disabled", async () => {
  let installed = false;
  const managedMcp = mcp();
  const sessions = new SessionService({
    store: {
      getManagedMcpBySlug: async () => managedMcp,
      upsertInstallation: async () => {
        installed = true;
        return { ...installation, scopes: [BROWSER_SCOPE] };
      },
    } as unknown as Store,
    cas: {} as never,
    keyRing,
    clock: { now: () => new Date("2026-12-09T10:00:00Z") },
    logger: createSilentLogger(),
    assertionIssuer: issuer,
    assertionTtlSeconds: 300,
    dataTokenTtlSeconds: 90,
    agentSessionTtlSeconds: 3600,
    browserEnabled: false,
  });

  await assert.rejects(
    () =>
      sessions.installManagedMcp({
        userId: user.id,
        principal: { kind: "agent", id: "agent-1" },
        slug: managedMcp.slug,
        scopes: [BROWSER_SCOPE],
        riskAcknowledged: true,
      }),
    (error: unknown) =>
      error instanceof AppError && error.code === "BROWSER_DISABLED",
  );
  assert.equal(installed, false);
});
