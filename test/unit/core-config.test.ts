import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  describeConfig,
  isLoopbackHost,
  loadConfig,
  loadDatabaseConfig,
  parseMasterKey,
} from '../../src/core/config.js';
import { NovaError } from '../../src/core/errors.js';

const MASTER_KEY = Buffer.alloc(32, 7).toString('base64');
const DATABASE_URL = 'postgres://nova_app:secret@127.0.0.1:5432/nova_mcp';

function env(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    DATABASE_URL,
    NOVA_MASTER_KEY: MASTER_KEY,
    ...overrides,
  };
}

/** Assert that a loader rejects configuration with CONFIG_INVALID. */
function configError(run: () => unknown): NovaError {
  try {
    run();
  } catch (error) {
    if (error instanceof NovaError) {
      assert.equal(error.code, 'CONFIG_INVALID', `unexpected error code: ${error.code}`);
      return error;
    }
    throw error;
  }
  throw new Error('expected configuration to be rejected');
}

test('loadConfig fills documented defaults for a loopback deployment', () => {
  const config = loadConfig(env());

  assert.deepEqual(config.http, { host: '127.0.0.1', port: 3927, path: '/mcp' });
  assert.equal(config.portal.publicBaseUrl, 'http://localhost:3927');
  assert.equal(config.portal.secureCookies, false);
  assert.equal(config.portal.trustProxy, false);
  assert.equal(config.oauth.accessTokenTtlSeconds, 3600);
  assert.equal(config.oauth.refreshTokenTtlSeconds, 30 * 24 * 3600);
  assert.equal(config.auth.agentSessionTtlSeconds, 30 * 24 * 3600);
  assert.equal(config.auth.assertionIssuer, 'http://localhost:3927');
  assert.equal(config.cas.baseUrl, 'https://authserver.nju.edu.cn');
  assert.equal(config.cas.service, 'https://authserver.nju.edu.cn/authserver/a');
  assert.equal(config.cas.dllt, 'mobileLogin');
  assert.equal(config.keepalive.enabled, true);
  assert.equal(config.autoMigrate, false);
  assert.equal(config.masterKey.length, 32);
});

test('the reported version comes from package.json, not the npm environment', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
    version: string;
  };
  // `node dist/index.js` in production does not set npm_package_version, and a
  // hardcoded fallback silently drifted from package.json before.
  const production = loadConfig(env());
  assert.equal(production.version, manifest.version);

  const underNpm = loadConfig(env({ npm_package_version: '9.9.9' }));
  assert.equal(underNpm.version, manifest.version);
});

test('the master key is required and must decode to 32 bytes', () => {
  assert.match(configError(() => loadConfig(env({ NOVA_MASTER_KEY: undefined }))).message, /required/);
  assert.match(configError(() => loadConfig(env({ NOVA_MASTER_KEY: '   ' }))).message, /empty/);
  assert.match(
    configError(() => loadConfig(env({ NOVA_MASTER_KEY: 'not a key!' }))).message,
    /base64 or 64 hex/,
  );
  assert.match(
    configError(() => loadConfig(env({ NOVA_MASTER_KEY: Buffer.alloc(16, 1).toString('base64') }))).message,
    /exactly 32 bytes/,
  );

  const inlineAndFile = configError(() =>
    loadConfig(env({ NOVA_MASTER_KEY_FILE: './key.txt' })),
  );
  assert.match(inlineAndFile.message, /only one of/);
});

test('parseMasterKey accepts hex and base64 but rejects other shapes', () => {
  assert.deepEqual(parseMasterKey('11'.repeat(32)), Buffer.alloc(32, 0x11));
  assert.deepEqual(parseMasterKey(MASTER_KEY), Buffer.alloc(32, 7));
  assert.deepEqual(parseMasterKey(`  ${MASTER_KEY}  `), Buffer.alloc(32, 7));

  assert.throws(() => parseMasterKey(''), NovaError);
  assert.throws(() => parseMasterKey('zzzz'), NovaError);
});

test('loadDatabaseConfig does not require the application master key', () => {
  const config = loadDatabaseConfig({ DATABASE_URL });
  assert.equal(config.databaseUrl, DATABASE_URL);
  assert.equal(config.databasePoolMax, 10);
  assert.equal(config.databaseSsl, false);
  assert.equal(config.logLevel, 'info');
});

test('database TLS is opt-in and keeps certificate verification by default', () => {
  const required = loadDatabaseConfig(env({ NOVA_DB_SSL: 'require' }));
  assert.deepEqual(required.databaseSsl, { rejectUnauthorized: true });

  const relaxed = loadDatabaseConfig(env({ NOVA_DB_SSL: 'require', NOVA_DB_SSL_REJECT_UNAUTHORIZED: 'false' }));
  assert.deepEqual(relaxed.databaseSsl, { rejectUnauthorized: false });

  assert.throws(() => loadDatabaseConfig(env({ NOVA_DB_SSL: 'prefer' })), NovaError);
});

test('DATABASE_URL must be a PostgreSQL URL', () => {
  assert.match(configError(() => loadDatabaseConfig({})).message, /required/);
  assert.match(
    configError(() => loadDatabaseConfig({ DATABASE_URL: 'mysql://host/db' })).message,
    /postgres/,
  );
  assert.match(
    configError(() => loadDatabaseConfig({ DATABASE_URL: 'not a url' })).message,
    /not a valid PostgreSQL URL/,
  );
  // A migration job must not need NOVA_MASTER_KEY.
  assert.throws(() => loadConfig({ DATABASE_URL }), NovaError);
});

test('a non-loopback listener requires an explicit public base URL', () => {
  assert.match(
    configError(() => loadConfig(env({ NOVA_HTTP_HOST: '0.0.0.0' }))).message,
    /NOVA_PUBLIC_BASE_URL is required/,
  );

  const config = loadConfig(
    env({
      NOVA_HTTP_HOST: '0.0.0.0',
      NOVA_PUBLIC_BASE_URL: 'https://nova.example.com',
      NOVA_COOKIE_SECURE: 'true',
    }),
  );
  assert.equal(config.portal.publicBaseUrl, 'https://nova.example.com');
  assert.equal(config.portal.secureCookies, true);
});

test('NOVA_PUBLIC_BASE_URL must be a bare origin', () => {
  const withPath = configError(() =>
    loadConfig(env({ NOVA_PUBLIC_BASE_URL: 'https://nova.example.com/app' })),
  );
  assert.match(withPath.message, /without a path/);

  const withCredentials = configError(() =>
    loadConfig(env({ NOVA_PUBLIC_BASE_URL: 'https://user:pass@nova.example.com' })),
  );
  assert.match(withCredentials.message, /embedded credentials/);

  const withQuery = configError(() =>
    loadConfig(env({ NOVA_PUBLIC_BASE_URL: 'https://nova.example.com?x=1' })),
  );
  assert.match(withQuery.message, /without a path/);
});

test('plain HTTP is rejected outside loopback unless explicitly allowed', () => {
  assert.match(
    configError(() => loadConfig(env({ NOVA_PUBLIC_BASE_URL: 'http://nova.example.com' }))).message,
    /must use https/,
  );

  const allowed = loadConfig(
    env({ NOVA_PUBLIC_BASE_URL: 'http://nova.example.com', NOVA_PUBLIC_ALLOW_INSECURE: 'true' }),
  );
  assert.equal(allowed.portal.publicBaseUrl, 'http://nova.example.com');
  assert.equal(allowed.portal.secureCookies, false);
});

test('secure cookies require an HTTPS public URL', () => {
  assert.match(
    configError(() => loadConfig(env({ NOVA_COOKIE_SECURE: 'true' }))).message,
    /requires an https/,
  );
  // The default follows the public URL instead of failing.
  assert.equal(loadConfig(env()).portal.secureCookies, false);
});

test('the HTTP path must be a safe absolute path', () => {
  assert.match(
    configError(() => loadConfig(env({ NOVA_HTTP_PATH: 'mcp' }))).message,
    /must start with \//,
  );
  assert.match(
    configError(() => loadConfig(env({ NOVA_HTTP_PATH: '/mcp?x=1' }))).message,
    /must not contain/,
  );
  assert.match(
    configError(() => loadConfig(env({ NOVA_HTTP_PATH: '/' }))).message,
    /must not be the site root/,
  );
  assert.match(
    configError(() => loadConfig(env({ NOVA_HTTP_PATH: '//evil.example/mcp' }))).message,
    /must start with a single/,
  );
  assert.match(
    configError(() => loadConfig(env({ NOVA_HTTP_PATH: '/custom/../mcp' }))).message,
    /must not contain \. or \.\./,
  );
  assert.equal(loadConfig(env({ NOVA_HTTP_PATH: '/custom/mcp' })).http.path, '/custom/mcp');
  assert.equal(loadConfig(env({ NOVA_HTTP_PATH: '/custom/mcp/' })).http.path, '/custom/mcp');
});

test('strict booleans and bounded integers reject typos instead of guessing', () => {
  assert.match(configError(() => loadConfig(env({ NOVA_KEEPALIVE_ENABLED: 'maybe' }))).message, /true or false/);
  assert.match(configError(() => loadConfig(env({ NOVA_HTTP_PORT: '70000' }))).message, /between 1 and 65535/);
  assert.match(configError(() => loadConfig(env({ NOVA_HTTP_PORT: '3927.5' }))).message, /integer/);
});

test('describeConfig never prints database credentials', () => {
  const config = loadConfig(env());
  const described = JSON.stringify(describeConfig(config));

  assert.equal(described.includes('secret'), false);
  assert.match(described, /nova_app@127\.0\.0\.1:5432\/nova_mcp/);
  assert.equal(described.includes(MASTER_KEY), false);
});

test('isLoopbackHost recognises only real loopback names', () => {
  for (const host of ['127.0.0.1', '127.1.2.3', 'localhost', 'LOCALHOST', '::1', '[::1]']) {
    assert.equal(isLoopbackHost(host), true, host);
  }
  for (const host of ['0.0.0.0', '192.168.1.10', 'localhost.example.com', '::2', '']) {
    assert.equal(isLoopbackHost(host), false, host);
  }
});


