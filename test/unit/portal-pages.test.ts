import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ManagedMcpPublicView } from '../../src/auth/api.js';
import {
  appsPage,
  docsPage,
  escapeHtml,
  homePage,
  loginPage,
} from '../../src/portal/pages.js';

const calendarMcp: ManagedMcpPublicView = {
  id: '00000000-0000-0000-0000-000000000001',
  slug: 'calendar',
  name: '校园日历',
  description: '课程与校历',
  audience: 'calendar',
  allowedScopes: ['calendar.read'],
  requiredAttributes: { affiliation: ['student'] },
};
const catalog = [calendarMcp];

test('escapeHtml neutralises every HTML metacharacter', () => {
  assert.equal(escapeHtml('&'), '&amp;');
  assert.equal(escapeHtml('<'), '&lt;');
  assert.equal(escapeHtml('>'), '&gt;');
  assert.equal(escapeHtml('"'), '&quot;');
  assert.equal(escapeHtml("'"), '&#39;');
});

test('escapeHtml defuses a reflected XSS payload', () => {
  const payload = `<img src=x onerror="alert('pwned')">`;
  const escaped = escapeHtml(payload);

  assert.equal(escaped, '&lt;img src=x onerror=&quot;alert(&#39;pwned&#39;)&quot;&gt;');
  assert.equal(escaped.includes('<'), false);
  assert.equal(escaped.includes('>'), false);
});

test('escapeHtml escapes ampersands once, not recursively', () => {
  // Re-escaping an already escaped entity would render "&amp;lt;" to the user.
  assert.equal(escapeHtml('&lt;'), '&amp;lt;');
  assert.equal(escapeHtml('a & b'), 'a &amp; b');
});

test('escapeHtml leaves ordinary user text intact', () => {
  assert.equal(escapeHtml('张三 2026-11-16'), '张三 2026-11-16');
  assert.equal(escapeHtml(''), '');
});

test('login page preserves a same-origin continuation in the form action', () => {
  const html = loginPage({ next: '/apps/calendar?from=home' });
  assert.match(html, /action="\/login\?next=%2Fapps%2Fcalendar%3Ffrom%3Dhome"/);
  assert.match(html, /name="username"/);
});

test('login page renders a notice once', () => {
  const html = loginPage({ notice: '已退出南京大学会话。' });
  assert.equal(html.split('已退出南京大学会话。').length - 1, 1);
});

test('catalog links unauthenticated users through login to the install page', () => {
  const html = homePage({
    catalog,
    loggedIn: false,
    mcpUrl: 'https://mcp.njunova.com/mcp',
  });
  assert.match(html, /href="\/login\?next=%2Fapps%2Fcalendar"/);
  assert.match(html, /\/mcp\/calendar/);
  assert.match(html, /需要身份属性/);
  assert.match(html, /affiliation=student/);
});

test('homepage displays the configured gateway host', () => {
  const html = homePage({
    catalog,
    loggedIn: false,
    mcpUrl: 'https://proxy.example.edu:8443/edge/mcp',
  });
  assert.match(html, /proxy\.example\.edu:8443/);
  assert.doesNotMatch(html, /mcp\.njunova\.com/);
  assert.match(html, /\/edge\/mcp\/calendar/);
});

test('homepage keeps one page-level action and plain navigation links', () => {
  const html = homePage({
    catalog: [],
    loggedIn: false,
    mcpUrl: 'https://mcp.njunova.com/mcp',
  });
  assert.match(html, /让 MCP 认识你的南大身份/);
  assert.match(html, /href="#catalog"/);
  assert.match(html, /class="nav"/);
  assert.match(html, /还没有发布 MCP/);
  assert.equal((html.match(/阅读接入文档/g) ?? []).length, 1);
  assert.doesNotMatch(html, /class="btn secondary" href="\/docs"/);
  assert.equal((html.match(/class="btn" href=/g) ?? []).length, 1);
});

test('homepage uses the catalog card action instead of duplicating the hero CTA', () => {
  const html = homePage({
    catalog,
    loggedIn: true,
    mcpUrl: 'https://mcp.njunova.com/mcp',
  });
  assert.equal((html.match(/class="btn" href=/g) ?? []).length, 1);
  assert.equal((html.match(/class="btn secondary" href="\/apps\/calendar"/g) ?? []).length, 1);
  assert.match(html, /权限/);
  assert.doesNotMatch(html, /<span class="pill">calendar<\/span>/);
  assert.doesNotMatch(html, /href="\/dashboard">控制台<\/a><a class="btn"/);
});

test('docs derive endpoints and the JWT sample from the catalog', () => {
  const html = docsPage({ mcpUrl: 'https://mcp.njunova.com/managed', catalog, loggedIn: false });
  assert.match(html, /https:\/\/mcp\.njunova\.com\/managed\/calendar/);
  assert.doesNotMatch(html, /https:\/\/mcp\.njunova\.com\/mcp\/calendar/);
  assert.match(html, /audience: &quot;calendar&quot;/);
  assert.match(html, /includes\(&quot;calendar\.read&quot;\)/);
  assert.doesNotMatch(html, /includes\(&quot;calendar:read&quot;\)/);
  assert.match(html, /<span class="mono">EdDSA<\/span>/);
  assert.doesNotMatch(html, /`EdDSA`/);
  assert.match(html, /class="toc"/);
  assert.doesNotMatch(html, /class="btn secondary" href="#endpoint"/);
});

test('apps page marks installed principals and offers uninstall', () => {
  const html = appsPage({
    mcp: calendarMcp,
    principals: [
      { kind: 'agent', id: 'agent-1', name: '我的 Agent', detail: 'Nova Agent', lastSeenAt: null },
      { kind: 'oauth_client', id: 'client-1', name: 'Claude', detail: 'OAuth 客户端', lastSeenAt: null },
    ],
    mcpUrl: 'https://mcp.njunova.com/custom/mcp',
    installations: [
      {
        managedMcpId: calendarMcp.id,
        slug: 'calendar',
        name: '校园日历',
        description: '课程与校历',
        principalKind: 'agent',
        principalId: 'agent-1',
        scopes: ['calendar.read'],
        installedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  });
  assert.match(html, /value="agent:agent-1" checked/);
  assert.match(html, /action="\/apps\/calendar\/uninstall"/);
  assert.match(html, /\/custom\/mcp\/calendar/);
  assert.match(html, /已安装/);
});

test('page endpoints tolerate a trailing slash in the configured MCP path', () => {
  const home = homePage({
    catalog,
    loggedIn: true,
    mcpUrl: 'https://mcp.njunova.com/mcp/',
  });
  assert.match(home, /\/mcp\/calendar/);
  assert.doesNotMatch(home, /\/mcp\/\/calendar/);

  const docs = docsPage({ mcpUrl: 'https://mcp.njunova.com/managed/', catalog, loggedIn: false });
  assert.match(docs, /https:\/\/mcp\.njunova\.com\/managed\/calendar/);
  assert.doesNotMatch(docs, /managed\/\/calendar/);
});
