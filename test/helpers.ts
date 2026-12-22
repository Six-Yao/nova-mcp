import type { AuthContext, ManagedMcpInstallation, NjuSession, User } from "../src/core/api.js";
import type { BoxConnectionProvisioner } from "../src/auth/api.js";

export const user: User = {
  id: "11111111-1111-4111-8111-111111111111",
  njuSub: "20250001",
  identity: { affiliation: ["student"] },
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
};

export const njuSession: NjuSession = {
  id: "22222222-2222-4222-8222-222222222222",
  userId: user.id,
  status: "active",
  authTime: new Date("2026-01-01T00:00:00Z"),
  lastCheckedAt: new Date("2026-01-01T00:00:00Z"),
  createdAt: new Date("2026-01-01T00:00:00Z"),
};

export const installation: ManagedMcpInstallation = {
  id: "33333333-3333-4333-8333-333333333333",
  userId: user.id,
  principalKind: "oauth_client",
  principalId: "nova_client_test",
  managedMcpId: "44444444-4444-4444-8444-444444444444",
  scopes: ["nju-academic:read"],
  createdAt: new Date("2026-01-01T00:00:00Z"),
  revokedAt: null,
};

export const authContext: AuthContext = {
  user,
  njuSession,
  principal: { kind: "oauth_client", id: "nova_client_test" },
  agentId: null,
  agentSessionId: null,
  scopes: ["nju-academic:read"],
};

export const boxProvisioner: BoxConnectionProvisioner = {
  provision: async () => undefined,
  remove: async () => undefined,
  state: async () => "disconnected",
};
