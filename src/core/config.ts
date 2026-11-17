import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { configError } from './errors.js';
import { parseLogLevel, type LogLevel } from './logger.js';

export type CasLoginMode = 'mobileLogin' | 'generalLogin';

export interface CasConfig {
  baseUrl: string;
  service: string;
  dllt: CasLoginMode;
  timeoutMs: number;
  userAgent: string;
}

export interface KeepaliveConfig {
  enabled: boolean;
  verifyIntervalSeconds: number;
  tickSeconds: number;
  batchSize: number;
  backoffBaseSeconds: number;
  backoffMaxSeconds: number;
}

export interface HttpConfig {
  host: string;
  port: number;
  path: string;
}

export interface PortalConfig {
  publicBaseUrl: string;
  secureCookies: boolean;
  trustProxy: boolean;
  sessionTtlSeconds: number;
  loginRateLimit: number;
  loginRateWindowSeconds: number;
}

export interface OAuthConfig {
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
}

export interface AuthConfig {
  /** Lifetime of one MCP transport session (Mcp-Session-Id). */
  agentSessionTtlSeconds: number;
  assertionIssuer: string;
}

export interface DatabaseConfig {
  databaseUrl: string;
  databasePoolMax: number;
  databaseSsl: false | { rejectUnauthorized: boolean };
  logLevel: LogLevel;
}

export interface AppConfig extends DatabaseConfig {
  masterKey: Buffer;
  autoMigrate: boolean;
  http: HttpConfig;
  portal: PortalConfig;
  auth: AuthConfig;
  oauth: OAuthConfig;
  cas: CasConfig;
  keepalive: KeepaliveConfig;
  packageRoot: string;
  version: string;
}

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

/**
 * Version reported in logs and health output. It is read from the shipped
 * manifest so `node dist/index.js` and `npm run dev` cannot drift apart; the
 * previous npm-env-only fallback froze at whatever value was hardcoded here.
 */
const PACKAGE_VERSION = readPackageVersion();

function readPackageVersion(): string {
  try {
    const manifest = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { version?: unknown };
    return typeof manifest.version === 'string' && manifest.version.trim() !== ''
      ? manifest.version.trim()
      : 'unknown';
  } catch {
    return 'unknown';
  }
}

export function parseMasterKey(raw: string): Buffer {
  const value = raw.trim();
  if (value.length === 0) throw configError('NOVA_MASTER_KEY is empty.');

  let key: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    key = Buffer.from(value, 'hex');
  } else {
    if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(value)) {
      throw configError('NOVA_MASTER_KEY must be base64 or 64 hex characters.');
    }
    key = Buffer.from(value, 'base64');
  }

  if (key.length !== 32) {
    throw configError(
      `NOVA_MASTER_KEY must decode to exactly 32 bytes (got ${key.length}). ` +
        'Generate one with: npm run keygen',
    );
  }
  return key;
}

function resolveMasterKey(env: NodeJS.ProcessEnv): Buffer {
  const inline = env.NOVA_MASTER_KEY;
  const file = env.NOVA_MASTER_KEY_FILE;
  if (inline && file) {
    throw configError('Set only one of NOVA_MASTER_KEY and NOVA_MASTER_KEY_FILE.');
  }
  if (inline) return parseMasterKey(inline);
  if (file) {
    const path = isAbsolute(file) ? file : resolve(process.cwd(), file);
    let contents: string;
    try {
      contents = readFileSync(path, 'utf8');
    } catch (error) {
      throw configError(`Cannot read NOVA_MASTER_KEY_FILE at ${path}: ${(error as Error).message}`);
    }
    return parseMasterKey(contents);
  }
  throw configError(
    'NOVA_MASTER_KEY is required (32-byte base64/hex, or set NOVA_MASTER_KEY_FILE). ' +
      'Generate one with: npm run keygen',
  );
}

function readInt(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw configError(`${name} must be an integer between ${min} and ${max} (got "${raw}").`);
  }
  return value;
}

function readBool(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (raw === undefined || raw === '') return fallback;
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  throw configError(`${name} must be true or false (got "${raw}").`);
}

function readChoice<T extends string>(
  env: NodeJS.ProcessEnv,
  name: string,
  choices: readonly T[],
  fallback: T,
): T {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (!(choices as readonly string[]).includes(raw)) {
    throw configError(`${name} must be one of: ${choices.join(', ')}.`);
  }
  return raw as T;
}

function resolveDatabaseUrl(env: NodeJS.ProcessEnv): string {
  const inline = env.DATABASE_URL?.trim();
  const file = env.DATABASE_URL_FILE?.trim();
  if (inline && file) {
    throw configError('Set only one of DATABASE_URL and DATABASE_URL_FILE.');
  }
  if (inline) return inline;
  if (!file) throw configError('DATABASE_URL is required.');

  const path = isAbsolute(file) ? file : resolve(process.cwd(), file);
  let contents: string;
  try {
    contents = readFileSync(path, 'utf8').trim();
  } catch (error) {
    throw configError(`Cannot read DATABASE_URL_FILE at ${path}: ${(error as Error).message}`);
  }
  if (!contents) throw configError(`DATABASE_URL_FILE at ${path} is empty.`);
  return contents;
}

/**
 * Database-only configuration. Migration jobs must not need the application
 * master key just to open a connection and apply DDL.
 */
export function loadDatabaseConfig(env: NodeJS.ProcessEnv = process.env): DatabaseConfig {
  const databaseUrl = resolveDatabaseUrl(env);
  let database: URL;
  try {
    database = new URL(databaseUrl);
  } catch {
    throw configError('DATABASE_URL is not a valid PostgreSQL URL.');
  }
  if (database.protocol !== 'postgres:' && database.protocol !== 'postgresql:') {
    throw configError('DATABASE_URL must use the postgres:// or postgresql:// scheme.');
  }

  const sslMode = readChoice(env, 'NOVA_DB_SSL', ['disable', 'require'], 'disable');
  return {
    databaseUrl,
    databasePoolMax: readInt(env, 'NOVA_DB_POOL_MAX', 10, 1, 100),
    databaseSsl:
      sslMode === 'require'
        ? { rejectUnauthorized: readBool(env, 'NOVA_DB_SSL_REJECT_UNAUTHORIZED', true) }
        : false,
    logLevel: parseLogLevel(env.NOVA_LOG_LEVEL),
  };
}

function normalizeHttpPath(value: string): string {
  if (!value.startsWith('/')) {
    throw configError('NOVA_HTTP_PATH must start with /.');
  }
  if (/[\s\\\u0000-\u001f?#]/.test(value)) {
    throw configError('NOVA_HTTP_PATH must not contain whitespace, backslashes, controls, query or fragment.');
  }
  if (value.length > 256) throw configError('NOVA_HTTP_PATH must be at most 256 characters.');
  if (value.startsWith('//')) {
    throw configError('NOVA_HTTP_PATH must start with a single /; protocol-relative paths are not allowed.');
  }
  // `new URL(path, base)` normalizes dot segments. Reject them instead of
  // accepting a path that the HTTP router can never match.
  if (value.split('/').some((segment) => segment === '.' || segment === '..')) {
    throw configError('NOVA_HTTP_PATH must not contain . or .. path segments.');
  }
  // A trailing slash is almost always an operator typo. Strip it so the exact
  // MCP route and the `/mcp/<slug>` prefix agree.
  const normalized = value.replace(/\/+$/, '');
  // `/` would collide with the portal home page and make every managed route
  // start with `//`; reject it instead of accepting an unreachable config.
  if (!normalized) {
    throw configError('NOVA_HTTP_PATH must not be the site root; use a dedicated prefix such as /mcp.');
  }
  return normalized;
}

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (normalized === 'localhost' || normalized === '::1') return true;
  return /^127(?:\.\d{1,3}){3}$/.test(normalized);
}

function publicBaseUrl(env: NodeJS.ProcessEnv, host: string, port: number): URL {
  const raw = env.NOVA_PUBLIC_BASE_URL?.trim();
  if (!raw) {
    if (!isLoopbackHost(host)) {
      throw configError(
        'NOVA_PUBLIC_BASE_URL is required when the HTTP listener binds a non-loopback address.',
      );
    }
    return new URL(`http://${isLoopbackHost(host) ? 'localhost' : host}:${port}`);
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw configError(`NOVA_PUBLIC_BASE_URL is not a valid URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw configError('NOVA_PUBLIC_BASE_URL must use http or https.');
  }
  if (url.username || url.password) {
    throw configError('NOVA_PUBLIC_BASE_URL must not contain embedded credentials.');
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw configError('NOVA_PUBLIC_BASE_URL must be an origin such as https://nova.example.com, without a path.');
  }
  if (
    url.protocol === 'http:' &&
    (!isLoopbackHost(host) || !isLoopbackHost(url.hostname)) &&
    !readBool(env, 'NOVA_PUBLIC_ALLOW_INSECURE', false)
  ) {
    throw configError(
      'NOVA_PUBLIC_BASE_URL must use https for a public host. ' +
        'Set NOVA_PUBLIC_ALLOW_INSECURE=true only for isolated development.',
    );
  }
  return url;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const database = loadDatabaseConfig(env);

  const casBase = env.NOVA_CAS_BASE_URL?.trim() || 'https://authserver.nju.edu.cn';
  let casUrl: URL;
  try {
    casUrl = new URL(casBase);
  } catch {
    throw configError(`NOVA_CAS_BASE_URL is not a valid URL: ${casBase}`);
  }
  if (casUrl.protocol !== 'https:' && !readBool(env, 'NOVA_CAS_ALLOW_INSECURE', false)) {
    throw configError('NOVA_CAS_BASE_URL must use https.');
  }
  if (casUrl.username || casUrl.password) {
    throw configError('NOVA_CAS_BASE_URL must not contain embedded credentials.');
  }
  if (casUrl.pathname !== '/' || casUrl.search || casUrl.hash) {
    throw configError('NOVA_CAS_BASE_URL must be an origin such as https://authserver.nju.edu.cn.');
  }

  const service = env.NOVA_CAS_SERVICE?.trim() || `${casUrl.origin}/authserver/a`;
  let serviceUrl: URL;
  try {
    serviceUrl = new URL(service);
  } catch {
    throw configError(`NOVA_CAS_SERVICE is not a valid URL: ${service}`);
  }
  if (serviceUrl.protocol !== 'https:' && !readBool(env, 'NOVA_CAS_ALLOW_INSECURE', false)) {
    throw configError('NOVA_CAS_SERVICE must use https.');
  }
  if (serviceUrl.username || serviceUrl.password || serviceUrl.hash) {
    throw configError('NOVA_CAS_SERVICE must not contain credentials or a fragment.');
  }

  const httpHost = env.NOVA_HTTP_HOST?.trim() || '127.0.0.1';
  const httpPort = readInt(env, 'NOVA_HTTP_PORT', 3927, 1, 65535);
  const publicUrl = publicBaseUrl(env, httpHost, httpPort);
  const secureCookies = readBool(env, 'NOVA_COOKIE_SECURE', publicUrl.protocol === 'https:');
  if (secureCookies && publicUrl.protocol !== 'https:') {
    throw configError('NOVA_COOKIE_SECURE=true requires an https NOVA_PUBLIC_BASE_URL.');
  }

  const packageRoot = resolve(process.cwd());

  return {
    ...database,
    masterKey: resolveMasterKey(env),
    autoMigrate: readBool(env, 'NOVA_DB_AUTO_MIGRATE', false),
    http: {
      host: httpHost,
      port: httpPort,
      path: normalizeHttpPath(env.NOVA_HTTP_PATH?.trim() || '/mcp'),
    },
    portal: {
      publicBaseUrl: publicUrl.origin,
      secureCookies,
      trustProxy: readBool(env, 'NOVA_TRUST_PROXY', false),
      sessionTtlSeconds: readInt(
        env,
        'NOVA_PORTAL_SESSION_SECONDS',
        365 * 24 * 3600,
        3600,
        365 * 24 * 3600,
      ),
      loginRateLimit: readInt(env, 'NOVA_LOGIN_RATE_LIMIT', 10, 1, 100),
      loginRateWindowSeconds: readInt(env, 'NOVA_LOGIN_RATE_WINDOW_SECONDS', 600, 60, 86_400),
    },
    oauth: {
      accessTokenTtlSeconds: readInt(
        env,
        'NOVA_OAUTH_ACCESS_SECONDS',
        3600,
        60,
        30 * 24 * 3600,
      ),
      refreshTokenTtlSeconds: readInt(
        env,
        'NOVA_OAUTH_REFRESH_SECONDS',
        30 * 24 * 3600,
        3600,
        365 * 24 * 3600,
      ),
    },
    auth: {
      agentSessionTtlSeconds: readInt(
        env,
        'NOVA_AGENT_SESSION_SECONDS',
        30 * 24 * 3600,
        3600,
        90 * 24 * 3600,
      ),
      assertionIssuer: env.NOVA_ASSERTION_ISSUER?.trim() || publicUrl.origin,
    },
    cas: {
      baseUrl: casUrl.origin,
      service,
      dllt: readChoice<CasLoginMode>(env, 'NOVA_CAS_DLLT', ['mobileLogin', 'generalLogin'], 'mobileLogin'),
      timeoutMs: readInt(env, 'NOVA_CAS_TIMEOUT_MS', 15_000, 1_000, 60_000),
      userAgent: env.NOVA_CAS_USER_AGENT?.trim() || DEFAULT_USER_AGENT,
    },
    keepalive: {
      enabled: readBool(env, 'NOVA_KEEPALIVE_ENABLED', true),
      verifyIntervalSeconds: readInt(
        env,
        'NOVA_KEEPALIVE_VERIFY_SECONDS',
        600,
        60,
        7 * 24 * 3600,
      ),
      tickSeconds: readInt(env, 'NOVA_KEEPALIVE_TICK_SECONDS', 30, 5, 3600),
      batchSize: readInt(env, 'NOVA_KEEPALIVE_BATCH', 5, 1, 50),
      backoffBaseSeconds: readInt(env, 'NOVA_KEEPALIVE_BACKOFF_BASE_SECONDS', 60, 5, 86_400),
      backoffMaxSeconds: readInt(env, 'NOVA_KEEPALIVE_BACKOFF_MAX_SECONDS', 3600, 60, 86_400),
    },
    packageRoot,
    version: PACKAGE_VERSION,
  };
}

export function describeConfig(config: AppConfig): Record<string, unknown> {
  return {
    version: config.version,
    database: redactDatabaseUrl(config.databaseUrl),
    cas: {
      baseUrl: config.cas.baseUrl,
      service: config.cas.service,
      dllt: config.cas.dllt,
      timeoutMs: config.cas.timeoutMs,
    },
    oauth: {
      accessTokenTtlSeconds: config.oauth.accessTokenTtlSeconds,
      refreshTokenTtlSeconds: config.oauth.refreshTokenTtlSeconds,
    },
    portal: {
      publicBaseUrl: config.portal.publicBaseUrl,
      secureCookies: config.portal.secureCookies,
      trustProxy: config.portal.trustProxy,
    },
    keepalive: config.keepalive,
    http: { host: config.http.host, port: config.http.port, path: config.http.path },
    auth: { assertionIssuer: config.auth.assertionIssuer },
    logLevel: config.logLevel,
  };
}

function redactDatabaseUrl(raw: string): string {
  try {
    const url = new URL(raw);
    return `${url.protocol}//${url.username ? `${url.username}@` : ''}${url.host}${url.pathname}`;
  } catch {
    return '[invalid database url]';
  }
}
