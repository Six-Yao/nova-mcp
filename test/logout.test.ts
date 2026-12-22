import assert from "node:assert/strict";
import test from "node:test";
import {
  createKeyRing,
  createSilentLogger,
} from "../src/core/api.js";
import { SessionService } from "../src/auth/api.js";
import type { Store, UserInstallation } from "../src/persistence/api.js";
import { boxProvisioner, installation, user } from "./helpers.js";

const clock = { now: () => new Date("2026-01-01T00:00:00Z") };
const keyRing = createKeyRing(Buffer.alloc(32, 7));

test("logout revokes NJU, Agent, OAuth and managed MCP state", async () => {
  const calls: string[] = [];
  const installations = [
    {
      installation: { ...installation, id: "installation-1" },
      managedMcp: {},
    },
    {
      installation: { ...installation, id: "installation-2" },
      managedMcp: {},
    },
  ] as unknown as UserInstallation[];
  const store = {
    revokeNjuSessions: async (userId: string) => {
      calls.push(`nju:${userId}`);
    },
    revokeAgentSessionsForUser: async (userId: string) => {
      calls.push(`agents:${userId}`);
    },
    listInstallationsForUser: async (userId: string) => {
      calls.push(`list-installations:${userId}`);
      return installations;
    },
    revokeInstallation: async (id: string) => {
      calls.push(`installation:${id}`);
    },
    deleteCacheForUser: async (userId: string) => {
      calls.push(`cache:${userId}`);
    },
  } as unknown as Store;
  const provisioner = {
    ...boxProvisioner,
    remove: async (userId: string) => {
      calls.push(`box:${userId}`);
    },
  };
  const sessions = new SessionService({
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
    boxProvisioner: provisioner,
    oauthAdmin: {
      revokeUser: async (userId) => {
        calls.push(`oauth:${userId}`);
      },
      revokeClient: async () => undefined,
    },
  });

  await sessions.logout(user.id);

  assert.deepEqual(calls, [
    `nju:${user.id}`,
    `agents:${user.id}`,
    `list-installations:${user.id}`,
    "installation:installation-1",
    "installation:installation-2",
    `cache:${user.id}`,
    `box:${user.id}`,
    `oauth:${user.id}`,
  ]);
});

test("single OAuth client revocation clears its managed MCP state", async () => {
  const calls: string[] = [];
  const store = {
    revokeManagedMcpForOAuthClient: async (input: {
      userId: string;
      clientId: string;
    }) => {
      calls.push(`managed:${input.userId}:${input.clientId}`);
    },
  } as unknown as Store;
  const sessions = new SessionService({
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
    boxProvisioner,
    oauthAdmin: {
      revokeUser: async () => undefined,
      revokeClient: async (userId, clientId) => {
        calls.push(`oauth:${userId}:${clientId}`);
      },
    },
  });

  await sessions.revokeOAuthClientGrant(user.id, "nova_client_test");

  assert.deepEqual(calls, [
    `managed:${user.id}:nova_client_test`,
    `oauth:${user.id}:nova_client_test`,
  ]);
});

test("uninstalling an MCP clears its managed session state", async () => {
  const calls: string[] = [];
  const managedMcp = {
    id: installation.managedMcpId,
    slug: "calendar",
    allowedScopes: ["nju-academic:read"],
  };
  const store = {
    getManagedMcpBySlug: async () => managedMcp,
    getInstallation: async () => ({ ...installation, id: "installation-1" }),
    revokeInstallation: async (id: string) => {
      calls.push(`installation:${id}`);
    },
    deleteManagedSessionsForPrincipal: async () => undefined,
    deleteCacheForUser: async () => undefined,
  } as unknown as Store;
  const sessions = new SessionService({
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
    boxProvisioner,
  });

  assert.equal(
    await sessions.uninstallManagedMcp({
      userId: user.id,
      principal: { kind: "oauth_client", id: "nova_client_test" },
      slug: "calendar",
    }),
    true,
  );
  assert.deepEqual(calls, ["installation:installation-1"]);
});
