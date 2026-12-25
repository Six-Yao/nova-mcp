import assert from "node:assert/strict";
import test from "node:test";
import {
  BROWSER_SCOPE,
  NOVA_VERSION,
} from "../src/core/api.js";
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
  renderDocsApi,
  renderDocsApiResource,
  renderHome,
} from "../src/portal/api.js";
import { installation, user } from "./helpers.js";

const mcp: ManagedMcp = {
  id: "44444444-4444-4444-8444-444444444444",
  slug: "academic",
  name: "Academic",
  audience: "academic",
  upstreamUrl: "https://academic.example/mcp",
  description: "课程与学业数据",
  allowedScopes: ["nju-academic:read", "nju-library:read"],
  requiredAttributes: {},
  status: "published",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
};

const agent = {
  id: "55555555-5555-4555-8555-555555555555",
  userId: user.id,
  clientName: "test-agent",
  createdAt: new Date("2026-01-01T00:00:00Z"),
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

const resources: DataResourceDescriptor[] = [{
  namespace: "academic",
  resource: "timetable",
  schema: "nju.academic.timetable",
  version: 1,
  scope: "nju-academic:read",
  params: ["term"],
  description: "<script>alert(1)</script>",
  dataExample: {
    courses: [{
      id: "course-1",
      name: "示例课程",
      weekday: 1,
      startSection: 1,
      endSection: 2,
    }],
  },
  schemaFields: [
    { path: "courses[]", type: "object[]", description: "课程时段列表" },
    { path: "courses[].weeks", type: "integer[]", description: "上课周次列表" },
  ],
}];

function visibleText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<input\b[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
}

test("home routes app cards to details without install forms", () => {
  const html = renderHome({
    mcps: [{
      ...mcp,
      description: "<script>alert(1)</script>",
    }],
    user: null,
    baseUrl: "https://nova.example",
  });

  assert.doesNotMatch(html, /<form\b/);
  assert.match(html, /href="\/apps\/academic"/);
  assert.match(html, /NJU OAuth Verification &amp; Access/);
  assert.match(html, /课程与学业数据|&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /https:\/\/nova\.example\/mcp/);
  assert.match(html, /href="\/docs\/quick-start"/);
  assert.match(html, /https:\/\/github\.com\/Six-Yao\/nova-mcp/);
  assert.ok(html.includes(`Nova v${NOVA_VERSION}`));
});

test("app detail is read-only and shows named connections only", () => {
  const html = renderApp({
    user: { user, njuSessionActive: true },
    mcp,
    agents: [agent],
    clients: [clientGrant],
    installations: [
      { installation, managedMcp: mcp },
      {
        installation: {
          ...installation,
          id: "66666666-6666-4666-8666-666666666666",
          principalKind: "agent",
          principalId: agent.id,
        },
        managedMcp: mcp,
      },
    ],
  });
  const text = visibleText(html);

  assert.doesNotMatch(html, /<form\b/);
  assert.match(html, /前往控制台管理/);
  assert.match(text, /test-agent/);
  assert.match(text, /Work Laptop/);
  assert.match(text, /Codex/);
  assert.doesNotMatch(text, /nju-academic:read|nju-library:read/);
  assert.doesNotMatch(text, /nova_client_test|55555555|11111111|44444444/);
});

test("dashboard owns install and uninstall while hiding identifiers", () => {
  const html = renderDashboard({
    user: { user, njuSessionActive: true },
    installations: [{ installation, managedMcp: mcp }],
    availableMcps: [{
      ...mcp,
      id: "77777777-7777-4777-8777-777777777777",
      slug: "calendar",
      name: "Calendar",
      description: "课程表日历",
    }],
    agents: [agent],
    clients: [clientGrant],
    message: "连接已更新。",
    messageTone: "ok",
  });
  const text = visibleText(html);

  assert.match(html, /action="\/dashboard\/install"/);
  assert.match(html, /action="\/dashboard\/uninstall"/);
  assert.match(html, /name="slug" value="calendar"/);
  assert.match(html, /name="principal" value="oauth_client:nova_client_test"/);
  assert.match(html, /name="client_id" value="nova_client_test"/);
  assert.match(text, /Work Laptop/);
  assert.match(text, /Codex/);
  assert.match(text, /test-agent/);
  assert.match(text, /连接已更新。/);
  assert.doesNotMatch(text, /nju-academic:read|nju-library:read/);
  assert.doesNotMatch(text, /nova_client_test|55555555|11111111|44444444/);
});

test("consent page names the requester without exposing ids or scopes", () => {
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
  const text = visibleText(html);

  assert.match(text, /授权请求/);
  assert.match(text, /Codex/);
  assert.match(text, /NJU Box/);
  assert.match(text, /独立的文件库/);
  assert.match(html, /name="device_label" value="Codex"/);
  assert.match(html, /允许授权/);
  assert.match(html, /name="scope" value="nju-academic:read"/);
  assert.doesNotMatch(text, /nju-academic:read/);
  assert.doesNotMatch(text, /nova_client_test/);
  assert.doesNotMatch(html, /type="checkbox"/);
});

test("browser risk is acknowledged once at install without a login page", () => {
  const browserMcp: ManagedMcp = {
    ...mcp,
    id: "88888888-8888-4888-8888-888888888888",
    slug: "browser",
    name: "Browser",
    allowedScopes: [BROWSER_SCOPE],
  };
  const dashboard = renderDashboard({
    user: { user, njuSessionActive: true },
    installations: [],
    availableMcps: [browserMcp],
    agents: [agent],
    clients: [],
  });
  assert.match(dashboard, /允许它用我的南大登录态操作网页/);
  assert.match(dashboard, /name="risk_ack"/);
  assert.doesNotMatch(dashboard, /\/dashboard\/browser-login/);

  const consent = renderConsent({
    user: { user, njuSessionActive: true },
    client,
    params: {
      client_id: client.clientId,
      redirect_uri: client.redirectUris[0]!,
      response_type: "code",
      scope: BROWSER_SCOPE,
      code_challenge: "a".repeat(43),
      code_challenge_method: "S256",
    },
  });
  assert.doesNotMatch(consent, /name="risk_ack"/);
  assert.doesNotMatch(consent, /type="checkbox"/);
  assert.doesNotMatch(consent, /\/dashboard\/browser-login/);
});

test("API reference lists each resource and the response envelope", () => {
  const html = renderDocsApi({
    baseUrl: "https://nova.example",
    resources,
  });

  assert.match(html, /<p>API<\/p>/);
  assert.match(html, /href="\/docs\/file-delivery"/);
  assert.match(html, /href="\/docs\/browser-access"/);
  assert.match(html, /href="\/docs\/api\/academic\/timetable"/);
  assert.match(html, /响应信封/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);

  const empty = renderDocsApi({
    baseUrl: "https://nova.example",
    resources: [],
  });
  assert.match(empty, /当前没有已发布的数据接口。/);
});

test("each API resource has its own reference page", () => {
  const html = renderDocsApiResource(
    { baseUrl: "https://nova.example", resources },
    "academic",
    "timetable",
  );

  assert.ok(html);
  assert.match(html, /aria-current="page">academic\/timetable/);
  assert.match(html, /nju-academic:read/);
  assert.match(html, /nju\.academic\.timetable/);
  assert.match(html, /nju:\/\/academic\/timetable/);
  assert.match(html, /数据结构/);
  assert.match(html, /data\.courses\[\]\.weeks/);
  assert.match(html, /上课周次列表/);
  assert.match(html, /示例课程/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
});

test("unknown API resources do not render a page", () => {
  assert.equal(
    renderDocsApiResource(
      { baseUrl: "https://nova.example", resources },
      "academic",
      "missing",
    ),
    null,
  );
});
