import assert from "node:assert/strict";
import test from "node:test";
import {
  AppError,
  createKeyRing,
  createSilentLogger,
  signJwt,
  type DataEnvelope,
} from "../src/core/api.js";
import {
  AcademicAdapter,
  DataPlane,
  DataRegistry,
  type DataAdapter,
} from "../src/data/api.js";
import type { Store } from "../src/persistence/api.js";
import { installation } from "./helpers.js";

const clock = { now: () => new Date("2026-01-01T00:00:00Z") };
const keyRing = createKeyRing(Buffer.alloc(32, 5));

const adapter: DataAdapter = {
  namespace: "test",
  resources: [
    {
      namespace: "test",
      resource: "items",
      schema: "test.items",
      version: 1,
      scope: "nju-test:read",
      params: ["term"],
      description: "测试资源",
      dataExample: { items: [] },
      schemaFields: [],
    },
  ],
  async read(context) {
    return { term: context.params.term ?? null, source: "adapter" };
  },
};

function token(input: {
  userId?: string;
  scope?: string;
  installationId?: string;
  principalId?: string;
  expiresAt?: number;
} = {}) {
  const userId = input.userId ?? installation.userId;
  const scope = input.scope ?? "nju-test:read";
  const installationId = input.installationId ?? installation.id;
  const principalId = input.principalId ?? installation.principalId;
  const now = Math.floor(clock.now().getTime() / 1000);
  return signJwt(
    {
      iss: "https://nova.example",
      sub: userId,
      aud: "nova-data",
      iat: now,
      exp: input.expiresAt ?? now + 90,
      jti: `jti-${userId}`,
      scope,
      principal_kind: installation.principalKind,
      principal_id: principalId,
      managed_mcp_id: installation.managedMcpId,
      installation_id: installationId,
    },
    keyRing,
  );
}

function plane(overrides: {
  installationRevoked?: boolean;
  active?: boolean;
} = {}) {
  const cache = new Map<string, DataEnvelope<unknown>>();
  const audit: unknown[] = [];
  const otherUserId = "99999999-9999-4999-8999-999999999999";
  const otherInstallationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const otherInstallation = {
    ...installation,
    id: otherInstallationId,
    userId: otherUserId,
    principalId: "nova_client_other",
    scopes: ["nju-test:read"],
  };
  const installations = new Map([
    [installation.id, { ...installation, scopes: ["nju-test:read", "other:read"] }],
    [otherInstallationId, otherInstallation],
  ]);
  const store = {
    getInstallationById: async (id: string) => {
      const found = installations.get(id);
      return found
        ? {
            ...found,
            revokedAt: overrides.installationRevoked ? clock.now() : null,
          }
        : null;
    },
    getManagedMcpById: async () => ({
      id: installation.managedMcpId,
      slug: "calendar",
      name: "Calendar",
      audience: "calendar",
      upstreamUrl: "https://calendar.example/mcp",
      description: "",
      allowedScopes: ["nju-test:read", "other:read"],
      requiredAttributes: {},
      status: "published",
      createdAt: clock.now(),
      updatedAt: clock.now(),
    }),
    getCache: async (key: string) => cache.get(key) ?? null,
    setCache: async (input: { key: string; envelope: DataEnvelope<unknown> }) => {
      cache.set(input.key, input.envelope);
    },
    recordAudit: async (event: unknown) => {
      audit.push(event);
    },
  } as unknown as Store;
  const result = new DataPlane({
    store,
    registry: new DataRegistry([adapter]),
    sessions: {
      hasActive: async () => overrides.active ?? true,
      withSession: async (_userId, _origin, run) =>
        run({ fetch: async () => new Response("{}") }),
    },
    keyRing,
    clock,
    logger: createSilentLogger(),
    assertionIssuer: "https://nova.example",
  });
  return { data: result, cache, audit, otherUserId, otherInstallationId };
}

test("data discovery filters resources by token scope", async () => {
  const { data } = plane();
  const body = await data.discover(token());
  assert.deepEqual(body, {
    resources: [
      {
        namespace: "test",
        resource: "items",
        schema: "test.items",
        version: 1,
        scope: "nju-test:read",
        params: ["term"],
      },
    ],
  });
  const empty = await data.discover(token({ scope: "other:read" }));
  assert.deepEqual(empty, { resources: [] });
  await assert.rejects(
    () => plane({ installationRevoked: true }).data.discover(token()),
    (error: unknown) => error instanceof AppError && error.code === "ACCESS_DENIED",
  );
  await assert.rejects(
    () => plane({ active: false }).data.discover(token()),
    (error: unknown) => error instanceof AppError && error.code === "ACCESS_DENIED",
  );
});

test("data read rechecks installation, caches per user and audits", async () => {
  const { data, cache, audit, otherUserId, otherInstallationId } = plane();
  const first = await data.read({
    token: token(),
    namespace: "test",
    resource: "items",
    params: { term: "2026-2027-1" },
    requestId: "req-1",
  });
  assert.equal(first.schema, "test.items");
  assert.equal(first.resource, "nju://test/items?term=2026-2027-1");
  assert.equal(cache.size, 1);
  await data.read({
    token: token(),
    namespace: "test",
    resource: "items",
    params: { term: "2026-2027-1" },
    requestId: "req-2",
  });
  assert.equal(cache.size, 1);
  await data.read({
    token: token({
      userId: otherUserId,
      installationId: otherInstallationId,
      principalId: "nova_client_other",
    }),
    namespace: "test",
    resource: "items",
    params: { term: "2026-2027-1" },
    requestId: "req-3",
  });
  assert.equal(cache.size, 2);
  await data.read({
    token: token(),
    namespace: "test",
    resource: "items",
    params: { term: "2026-2027-2" },
    requestId: "req-4",
  });
  assert.equal(cache.size, 3);
  assert.equal(audit.length, 4);
  const event = audit[0] as Record<string, unknown>;
  assert.equal(event.event, "nju_data_read");
  assert.equal(Object.hasOwn(event, "payload"), false);
  assert.equal(Object.hasOwn(event, "token"), false);
});

test("data rejects unknown params, resources and revoked installations", async () => {
  const { data } = plane();
  await assert.rejects(
    () =>
      data.read({
        token: token(),
        namespace: "test",
        resource: "items",
        params: { unknown: "1" },
        requestId: "req-1",
      }),
    (error: unknown) => error instanceof AppError && error.code === "INVALID_PARAMS",
  );
  await assert.rejects(
    () =>
      data.read({
        token: token(),
        namespace: "missing",
        resource: "items",
        params: {},
        requestId: "req-1",
      }),
    (error: unknown) => error instanceof AppError && error.code === "RESOURCE_NOT_FOUND",
  );
  await assert.rejects(
    () =>
      plane({ installationRevoked: true }).data.read({
        token: token(),
        namespace: "test",
        resource: "items",
        params: {},
        requestId: "req-1",
      }),
    (error: unknown) => error instanceof AppError && error.code === "ACCESS_DENIED",
  );
});

test("identity or data tokens cannot cross audiences", async () => {
  const { data } = plane();
  const wrong = token().replace(/\.[^.]+\./, ".AAAA.");
  await assert.rejects(
    () => data.discover(wrong),
    (error: unknown) => error instanceof AppError && error.code === "AUTH_REQUIRED",
  );
});

test("data rejects an expired token", async () => {
  const now = Math.floor(clock.now().getTime() / 1000);
  await assert.rejects(
    () => plane().data.discover(token({ expiresAt: now - 60 })),
    (error: unknown) => error instanceof AppError && error.code === "AUTH_REQUIRED",
  );
});

test("academic adapter reads and normalizes an ehall timetable", async () => {
  const requests: Array<{ url: URL; method: string }> = [];
  const adapter = new AcademicAdapter({
    baseUrl: new URL("https://ehallapp.example"),
    roleId: "20230211151103310",
    warningRoleId: "20220913102717892",
    programRoleId: "20220913102717892",
    sessions: {
      hasActive: async () => true,
      withSession: async (_userId, origins, run) => {
        assert.deepEqual(origins, ["https://ehallapp.example"]);
        return run({
          fetch: async (input, init) => {
            const url = new URL(input.toString());
            const method = init?.method ?? "GET";
            requests.push({ url, method });
            if (url.pathname.endsWith("/index.do")) {
              return new Response("<html></html>", { status: 200 });
            }
            if (url.pathname.includes("/changeAppRole/")) {
              return new Response("{}", { status: 200 });
            }
            if (url.pathname.endsWith("/cxxskclb.do")) {
              return new Response(
                JSON.stringify({
                  code: "0",
                  datas: {
                    cxxskclb: {
                      totalSize: 2,
                      rows: [
                        {
                          KCH: "00000000H",
                          JXBID: "2026-2027-1-00000000H-001",
                          KCM: "示例课程",
                          SKJS: "示例教师",
                          ZCXQJCDD:
                            "周一 1-2节 1-4周 仙I-101,周三 3-4节 2-16周(双) 仙Ⅱ-303",
                        },
                        {
                          KCH: "00000001H",
                          JXBID: "2026-2027-1-00000001H-001",
                          KCM: "另一门课",
                          SKJS: "另一位教师",
                          ZCXQJCDD: "周二 5节 1-3周,10-13周 教学楼 201",
                        },
                      ],
                    },
                  },
                }),
                { status: 200 },
              );
            }
            throw new Error(`unexpected request ${method} ${url}`);
          },
        });
      },
    },
  });

  assert.deepEqual(
    await adapter.read({
      userId: installation.userId,
      resource: "timetable",
      params: { term: "2026-2027-1" },
    }),
    {
      courses: [
        {
          id: "2026-2027-1-00000000H-001",
          name: "示例课程",
          teacher: "示例教师",
          location: "仙I-101",
          weekday: 1,
          startSection: 1,
          endSection: 2,
          weeks: [1, 2, 3, 4],
        },
        {
          id: "2026-2027-1-00000000H-001",
          name: "示例课程",
          teacher: "示例教师",
          location: "仙Ⅱ-303",
          weekday: 3,
          startSection: 3,
          endSection: 4,
          weeks: [2, 4, 6, 8, 10, 12, 14, 16],
        },
        {
          id: "2026-2027-1-00000001H-001",
          name: "另一门课",
          teacher: "另一位教师",
          location: "教学楼 201",
          weekday: 2,
          startSection: 5,
          endSection: 5,
          weeks: [1, 2, 3, 10, 11, 12, 13],
        },
      ],
    },
  );
  assert.equal(
    requests.some((request) => request.url.pathname.endsWith("/dqxnxq.do")),
    false,
  );
  assert.equal(
    requests.some(
      (request) =>
        request.method === "POST" &&
        request.url.pathname.endsWith("/cxxskclb.do"),
    ),
    true,
  );
});

test("academic adapter falls back to the current ehall term", async () => {
  const adapter = new AcademicAdapter({
    baseUrl: new URL("https://ehallapp.example"),
    roleId: "20230211151103310",
    warningRoleId: "20220913102717892",
    programRoleId: "20220913102717892",
    sessions: {
      hasActive: async () => true,
      withSession: async (_userId, _origins, run) =>
        run({
          fetch: async (input, init) => {
            const url = new URL(input.toString());
            if (url.pathname.endsWith("/index.do")) {
              return new Response("", { status: 200 });
            }
            if (url.pathname.includes("/changeAppRole/")) {
              return new Response("", { status: 200 });
            }
            if (url.pathname.endsWith("/dqxnxq.do")) {
              return new Response(
                JSON.stringify({
                  code: "0",
                  datas: {
                    dqxnxq: {
                      rows: [{ DM: "2026-2027-2" }],
                    },
                  },
                }),
                { status: 200 },
              );
            }
            if (url.pathname.endsWith("/cxxskclb.do")) {
              assert.equal(init?.method, "POST");
              assert.match(String(init?.body), /XNXQDM=2026-2027-2/);
              return new Response(
                JSON.stringify({
                  code: "0",
                  datas: {
                    cxxskclb: {
                      totalSize: 0,
                      rows: [],
                    },
                  },
                }),
                { status: 200 },
              );
            }
            throw new Error(`unexpected request ${url}`);
          },
        }),
    },
  });

  assert.deepEqual(
    await adapter.read({
      userId: installation.userId,
      resource: "timetable",
      params: {},
    }),
    { courses: [] },
  );
});

test("data registry advertises each registered scope once", () => {
  const registry = new DataRegistry([adapter]);
  assert.deepEqual(registry.scopes(), ["nju-test:read"]);
});
