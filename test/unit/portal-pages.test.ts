import assert from 'node:assert/strict';
import { test } from 'node:test';

import { escapeHtml } from '../../src/portal/pages.js';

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