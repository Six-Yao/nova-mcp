import assert from "node:assert/strict";
import test from "node:test";
import {
  AppError,
  createKeyRing,
  createSilentLogger,
  verifyJwt,
  type ManagedMcp,
} from "../src/core/api.js";
import { SessionService } from "../src/auth/api.js";
import type { Store } from "../src/persistence/api.js";
import { authContext, installation, njuSession } from "./helpers.js";

const clock = { now: () => new Date("2026-01-01T00:00:00Z") };
const keyRing = createKeyRing(Buffer.alloc(32, 4));

const mcp: ManagedMcp = {
  id: installation.managedMcpId,
  slug: "calendar",
  name: "Calendar",
  audience: "calendar",
  upstreamUrl: "https://calendar.example/mcp",
  description: "",
  allowedScopes: ["nju-academic:read", "nju-academic:write"],
  requiredAttributes: {},
  status: "published",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
};

function service(overrides: {
  mcp?: ManagedMcp;
  installation?: typeof installation | null;
} = {}) {
  const store = {
    getManagedMcpByAudience: async () => overrides.mcp ?? mcp,
    getInstallation: async () =>
      overrides.installation === undefined ? installation : overrides.installation,
    requireActiveNjuSession: async () => ({
      ...njuSession,
      castgcEnvelope: "unused",
    }),
  } as unknown as Store;
  return new SessionService({
    store,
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
  });
}

test("identity assertion is short-lived and bound to audience and principal", async () => {
  const assertion = await service().assertion(authContext, "calendar", undefined, 300);
  const claims = verifyJwt(assertion.assertion, {
    publicKey: keyRing.assertionPublicKey,
    expectedKeyId: keyRing.assertionKeyId,
    audience: "calendar",
    issuer: "https://nova.example",
    nowSeconds: Math.floor(clock.now().getTime() / 1000),
  });
  assert.equal(claims.sub, authContext.user.id);
  assert.equal(claims.agent_id, "oauth:nova_client_test");
  assert.equal(claims.nju_sub, "20250001");
  assert.equal(claims.scope, "nju-academic:read");
  assert.equal((claims.exp ?? 0) - (claims.iat ?? 0), 300);
  assert.equal(assertion.audience, "calendar");
});

test("assertion cannot expand installation scopes", async () => {
  await assert.rejects(
    () => service().assertion(authContext, "calendar", ["nju-academic:write"]),
    (error: unknown) => error instanceof AppError && error.code === "ACCESS_DENIED",
  );
  await assert.rejects(
    () =>
      service({
        installation: {
          ...installation,
          scopes: ["nju-academic:read", "nju-academic:write"],
        },
      }).assertion(authContext, "calendar", undefined),
    (error: unknown) => error instanceof AppError && error.code === "ACCESS_DENIED",
  );
});

test("assertion requires an installation and matching attributes", async () => {
  await assert.rejects(
    () => service({ installation: null }).assertion(authContext, "calendar", undefined),
    (error: unknown) => error instanceof AppError && error.code === "ACCESS_DENIED",
  );
  const facultyOnly = {
    ...mcp,
    requiredAttributes: { affiliation: ["faculty"] },
  };
  await assert.rejects(
    () => service({ mcp: facultyOnly }).assertion(authContext, "calendar", undefined),
    (error: unknown) => error instanceof AppError && error.code === "ACCESS_DENIED",
  );
});

test("data token is audience-bound to nova-data", async () => {
  const token = await service().issueDataToken(authContext, mcp);
  const claims = verifyJwt(token.token, {
    publicKey: keyRing.assertionPublicKey,
    expectedKeyId: keyRing.assertionKeyId,
    audience: "nova-data",
    issuer: "https://nova.example",
    nowSeconds: Math.floor(clock.now().getTime() / 1000),
  });
  assert.equal(claims.managed_mcp_id, mcp.id);
  assert.equal(claims.principal_kind, "oauth_client");
  assert.equal(claims.scope, "nju-academic:read");
});

test("assertion rejects a non-finite ttl", async () => {
  await assert.rejects(
    () => service().assertion(authContext, "calendar", undefined, Number.NaN),
    (error: unknown) => error instanceof AppError && error.code === "INVALID_INPUT",
  );
});
