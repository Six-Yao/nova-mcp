import assert from "node:assert/strict";
import test from "node:test";
import type { ManagedMcp } from "../src/core/api.js";
import { renderApp } from "../src/portal/api.js";
import { user } from "./helpers.js";

const mcp: ManagedMcp = {
  id: "44444444-4444-4444-8444-444444444444",
  slug: "academic",
  name: "Academic",
  audience: "academic",
  upstreamUrl: "https://academic.example/mcp",
  description: "",
  allowedScopes: ["nju-academic:read", "nju-library:read"],
  requiredAttributes: {},
  status: "published",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
};

test("install page shows declared scopes without per-scope inputs", () => {
  const html = renderApp({
    user: { user, njuSessionActive: true },
    mcp,
    agents: [{
      id: "55555555-5555-4555-8555-555555555555",
      userId: user.id,
      clientName: "test-agent",
      createdAt: new Date("2026-01-01T00:00:00Z"),
    }],
    clients: [],
    installations: [],
  });

  assert.doesNotMatch(html, /type="checkbox"/);
  assert.match(html, /nju-academic:read/);
  assert.match(html, /nju-library:read/);
  assert.match(html, /能力上限/);
});
