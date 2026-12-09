import assert from "node:assert/strict";
import test from "node:test";
import { BROWSER_SCOPE, NOVA_VERSION } from "../src/core/api.js";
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
  renderDocsBrowser,
  renderDocsData,
  renderDocsIdentity,
  renderDocsOverview,
  renderDocsQuickStart,
  renderDocsRegistration,
  renderErrorPage,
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

test("signed-in navigation does not duplicate the dashboard account link", () => {
  const html = renderHome({
    mcps: [],
    user: { user, njuSessionActive: true },
    baseUrl: "https://nova.example",
  });
  const text = visibleText(html);

  assert.match(html, /href="\/dashboard"[^>]*>控制台/);
  assert.doesNotMatch(html, /class="account-link"/);
  assert.doesNotMatch(text, /账户/);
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

test("dashboard omits empty sections", () => {
  const html = renderDashboard({
    user: { user, njuSessionActive: false },
    installations: [],
    availableMcps: [],
    agents: [],
    clients: [],
  });

  assert.doesNotMatch(html, /已安装 MCP<\/h2>/);
  assert.doesNotMatch(html, />可安装 MCP<\/h2>/);
  assert.doesNotMatch(html, /OAuth 授权<\/h3>/);
  assert.doesNotMatch(html, /身份<\/h3>/);
  assert.match(html, /南大会话已失效/);
});

test("dashboard suppresses an OAuth secondary label equal to the device label", () => {
  const html = renderDashboard({
    user: { user, njuSessionActive: true },
    installations: [],
    availableMcps: [],
    agents: [],
    clients: [{
      clientId: "nova_client_duplicate",
      clientName: "Codex",
      deviceLabel: "Codex",
    }],
  });
  const text = visibleText(html);

  assert.equal(text.match(/Codex/g)?.length, 1);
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
  assert.match(html, /name="device_label" value="Codex"/);
  assert.match(html, /允许授权/);
  assert.match(html, /name="scope" value="nju-academic:read"/);
  assert.doesNotMatch(text, /nju-academic:read/);
  assert.doesNotMatch(text, /nova_client_test/);
  assert.doesNotMatch(html, /type="checkbox"/);
});

test("consent page requires an unchecked browser risk acknowledgement", () => {
  const html = renderConsent({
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
    browserRisk: {
      allowedOrigins: ["https://ehallapp.nju.edu.cn"],
      sessionTtlSeconds: 900,
    },
  });

  assert.match(html, /高风险浏览器操作/);
  assert.match(html, /name="browser_risk" value="yes" required/);
  assert.match(html, /https:\/\/ehallapp\.nju\.edu\.cn/);
  assert.doesNotMatch(html, /name="browser_risk"[^>]*checked/);
});

test("dashboard shows the browser risk gate on the install form", () => {
  const browserMcp: ManagedMcp = {
    ...mcp,
    id: "88888888-8888-4888-8888-888888888888",
    slug: "nju-browser",
    name: "Browser",
    allowedScopes: [BROWSER_SCOPE],
  };
  const html = renderDashboard({
    user: { user, njuSessionActive: true },
    installations: [],
    availableMcps: [browserMcp],
    agents: [agent],
    clients: [clientGrant],
    browserRisk: {
      allowedOrigins: ["https://ehallapp.nju.edu.cn"],
      sessionTtlSeconds: 900,
    },
  });

  assert.match(html, /name="browser_risk" value="yes" required/);
  assert.match(html, /高风险浏览器操作/);
  assert.doesNotMatch(html, /name="browser_risk"[^>]*checked/);
});

test("dashboard does not offer browser install when the capability is disabled", () => {
  const browserMcp: ManagedMcp = {
    ...mcp,
    id: "88888888-8888-4888-8888-888888888888",
    slug: "nju-browser",
    name: "Browser",
    allowedScopes: [BROWSER_SCOPE],
  };
  const html = renderDashboard({
    user: { user, njuSessionActive: true },
    installations: [],
    availableMcps: [browserMcp],
    agents: [agent],
    clients: [clientGrant],
    browserRisk: null,
  });

  assert.match(html, /浏览器能力当前未启用/);
  assert.doesNotMatch(html, /action="\/dashboard\/install"/);
});

test("docs overview links the task-oriented pages", () => {
  const html = renderDocsOverview({
    baseUrl: "https://nova.example",
    resources,
  });

  assert.match(html, /href="\/docs\/quick-start"/);
  assert.match(html, /href="\/docs\/identity"/);
  assert.match(html, /href="\/docs\/data"/);
  assert.match(html, /href="\/docs\/browser"/);
  assert.match(html, /href="\/docs\/api"/);
  assert.match(html, /href="\/docs\/registration"/);
  assert.match(html, /aria-current="page">文档概览/);
  assert.match(html, /class="docs-toc"/);
});

test("quick start sends first-time installs to the dashboard", () => {
  const html = renderDocsQuickStart({
    baseUrl: "https://nova.example",
    resources,
  });

  assert.match(html, /https:\/\/nova\.example\/mcp\/example/);
  assert.match(html, /完成 OAuth 授权/);
  assert.match(html, /前往控制台/);
  assert.match(html, /设备备注/);
  assert.match(html, /上一页|下一页/);
});

test("identity docs describe principals, scopes and assertions", () => {
  const html = renderDocsIdentity({
    baseUrl: "https://nova.example",
    resources,
  });

  assert.match(html, /Mcp-Session-Id/);
  assert.match(html, /allowed_scopes/);
  assert.match(html, /EdDSA/);
  assert.match(html, /X-Nova-Data-Token/);
});

test("data docs link to the API reference and keep error semantics", () => {
  const html = renderDocsData({
    baseUrl: "https://nova.example",
    resources,
  });

  assert.match(html, /href="\/docs\/api"/);
  assert.doesNotMatch(html, /nju\.academic\.timetable|请求路径/);
  assert.match(html, /SCOPE_REQUIRED/);
  assert.match(html, /RESOURCE_NOT_FOUND/);
});

test("browser docs explain the dedicated MCP and high-risk boundary", () => {
  const html = renderDocsBrowser({
    baseUrl: "https://nova.example",
    resources,
  });

  assert.match(html, /NOVA_BROWSER_MCP_SLUG/);
  assert.match(html, /nju-browser:interact/);
  assert.match(html, /X-Nova-Browser-Token/);
  assert.match(html, /POST\s+\/nju\/v1\/browser\/sessions/);
  assert.match(html, /navigate/);
  assert.match(html, /snapshot/);
  assert.match(html, /CASTGC/);
  assert.match(html, /默认不勾选/);
  assert.match(html, /URL_NOT_ALLOWED/);
  assert.match(html, /<h1>浏览器能力<\/h1>/);
  assert.match(html, /aria-current="page">浏览器能力/);
});

test("API reference lists each resource and the response envelope", () => {
  const html = renderDocsApi({
    baseUrl: "https://nova.example",
    resources,
  });

  assert.match(html, /<p>API<\/p>/);
  assert.match(html, /href="\/docs\/api\/academic\/timetable"/);
  assert.match(html, /响应信封/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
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

test("API reference states when no resource is published", () => {
  const html = renderDocsApi({
    baseUrl: "https://nova.example",
    resources: [],
  });
  assert.match(html, /当前没有已发布的数据接口。/);
});

test("registration docs keep the upstream contract visible", () => {
  const html = renderDocsRegistration({
    baseUrl: "https://nova.example",
    resources,
  });

  assert.match(html, /upstream_url/);
  assert.match(html, /allowed_scopes/);
  assert.match(html, /X-Nova-Data-Token/);
  assert.match(html, /tools\/list/);
});

test("error pages use the shared portal shell", () => {
  const html = renderErrorPage({ status: 404, message: "页面不存在。" });

  assert.match(html, /class="error-code">404/);
  assert.match(html, /页面不存在。/);
  assert.match(html, /href="\/dashboard"/);
});
