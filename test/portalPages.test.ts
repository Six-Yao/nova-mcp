import assert from "node:assert/strict";
import test from "node:test";
import type {
  DataResourceDescriptor,
  ManagedMcp,
  OAuthClient,
  OAuthClientGrantView,
} from "../src/core/api.js";
import {
  renderApp,
  renderConsent,
  renderDashboard,
  renderDocs,
} from "../src/portal/api.js";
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

const client: OAuthClient = {
  clientId: "nova_client_test",
  clientSecretHash: null,
  clientName: "Codex",
  redirectUris: ["https://client.example/callback"],
  grantTypes: ["authorization_code"],
  tokenEndpointAuthMethod: "none",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
};

const clientGrant: OAuthClientGrantView = {
  clientId: client.clientId,
  clientName: client.clientName,
  deviceLabel: "Work Laptop",
};

test("install page shows the principal without scope controls", () => {
  const html = renderApp({
    user: { user, njuSessionActive: true },
    mcp,
    agents: [{
      id: "55555555-5555-4555-8555-555555555555",
      userId: user.id,
      clientName: "test-agent",
      createdAt: new Date("2026-01-01T00:00:00Z"),
    }],
    clients: [clientGrant],
    installations: [],
  });

  assert.doesNotMatch(html, /type="checkbox"/);
  assert.doesNotMatch(html, /nju-academic:read/);
  assert.doesNotMatch(html, /nju-library:read/);
  assert.match(html, /安装给/);
  assert.match(html, /test-agent/);
  assert.match(html, /OAuth · Work Laptop/);
});

test("consent page names the requester without a scope list", () => {
  const html = renderConsent({
    user: { user, njuSessionActive: true },
    client,
    params: {
      client_id: client.clientId,
      redirect_uri: client.redirectUris[0]!,
      response_type: "code",
      scope: "nju-academic:read",
      code_challenge: "a".repeat(43),
      code_challenge_method: "S256",
    },
  });

  assert.match(html, /授权请求/);
  assert.match(html, /Codex/);
  assert.match(html, /name="device_label" value="Codex"/);
  assert.match(html, /允许授权/);
  assert.doesNotMatch(html, /本次授予的 scope/);
  assert.doesNotMatch(html, /Scope 能力上限/);
  assert.doesNotMatch(html, /type="checkbox"/);
});

test("dashboard shows the device label and offers a single-client revoke", () => {
  const html = renderDashboard({
    user: { user, njuSessionActive: true },
    installations: [],
    agents: [],
    clients: [clientGrant],
    message: "授权已撤销。",
  });

  assert.match(html, /OAuth 授权/);
  assert.match(html, /<strong>Work Laptop<\/strong>/);
  assert.match(html, /Codex/);
  assert.match(html, /nova_client_test/);
  assert.match(html, /action="\/oauth\/clients\/revoke"/);
  assert.match(html, /name="client_id" value="nova_client_test"/);
  assert.match(html, /撤销授权/);
  assert.match(html, /授权已撤销。/);
});

test("docs page renders the adapter resource catalog", () => {
  const resources: DataResourceDescriptor[] = [{
    namespace: "academic",
    resource: "timetable",
    schema: "nju.academic.timetable",
    version: 1,
    scope: "nju-academic:read",
    params: ["term"],
    description: "<script>alert(1)</script>",
  }];

  const html = renderDocs("https://nova.example", resources);

  assert.match(html, /academic\/timetable/);
  assert.match(html, /nju-academic:read/);
  assert.match(html, /nju\.academic\.timetable/);
  assert.match(html, /term<\/code> 可选/);
  assert.match(html, /id<\/code> 不保证唯一/);
  assert.match(html, /作为受管 MCP 接入/);
  assert.match(html, /upstream_url/);
  assert.match(html, /allowed_scopes/);
  assert.match(html, /X-Nova-Data-Token/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
});

test("docs page states when no data resource is published", () => {
  const html = renderDocs("https://nova.example", []);
  assert.match(html, /当前没有已发布的数据接口。/);
});
