import { createKeyRing, parseMasterKey, type KeyRing } from "./crypto.js";

export interface AppConfig {
  listenHost: string;
  listenPort: number;
  publicBaseUrl: URL;
  assertionIssuer: string;
  databaseUrl: string;
  keyRing: KeyRing;
  assertionTtlSeconds: number;
  dataTokenTtlSeconds: number;
  agentSessionTtlSeconds: number;
  oauthAccessTokenTtlSeconds: number;
  oauthRefreshTokenTtlSeconds: number;
  oauthCodeTtlSeconds: number;
  cookieSecure: boolean;
  portalSessionTtlSeconds: number;
  cas: {
    baseUrl: URL;
    serviceUrl: string;
    timeoutMs: number;
    keepaliveIntervalMs: number;
  };
  academic: {
    baseUrl: URL | null;
    roleId: string;
    warningRoleId: string;
    programRoleId: string;
  } | null;
  workstudy: {
    baseUrl: URL | null;
  } | null;
  browser: {
    handoffTimeoutMs: number;
  } | null;
}

type Env = Record<string, string | undefined>;

function required(env: Env, key: string): string {
  const value = env[key]?.trim();
  if (!value) throw new Error(`${key} is required`);
  return value;
}

function integer(env: Env, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function boolean(env: Env, key: string, fallback: boolean): boolean {
  const raw = env[key]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  if (["0", "false", "no", "off"].includes(raw)) return false;
  throw new Error(`${key} must be a boolean`);
}

function httpUrl(value: string, key: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`${key} must use http or https`);
  }
  return url;
}

export function loadConfig(env: Env = process.env): AppConfig {
  const publicBaseUrl = httpUrl(
    env.NOVA_PUBLIC_BASE_URL?.trim() || "http://localhost:3000",
    "NOVA_PUBLIC_BASE_URL",
  );
  const masterKey = parseMasterKey(required(env, "NOVA_MASTER_KEY"));
  const casBaseUrl = httpUrl(
    env.NOVA_CAS_BASE_URL?.trim() || "https://authserver.nju.edu.cn",
    "NOVA_CAS_BASE_URL",
  );
  const serviceUrl = httpUrl(
    env.NOVA_CAS_SERVICE_URL?.trim() ||
      // NJU CAS only accepts pre-registered services; /authserver/a is the
      // built-in mobile-login endpoint used by the reference implementation.
      new URL("/authserver/a", casBaseUrl).toString(),
    "NOVA_CAS_SERVICE_URL",
  ).toString();
  const academicBase = env.NOVA_ACADEMIC_BASE_URL?.trim();
  const academicRoleId =
    env.NOVA_ACADEMIC_ROLE_ID?.trim() || "20230211151103310";
  if (!/^\d{1,32}$/.test(academicRoleId)) {
    throw new Error("NOVA_ACADEMIC_ROLE_ID must contain only digits");
  }
  const academicWarningRoleId =
    env.NOVA_ACADEMIC_WARNING_ROLE_ID?.trim() || "20220913102717892";
  const academicProgramRoleId =
    env.NOVA_ACADEMIC_PROGRAM_ROLE_ID?.trim() || "20220913102717892";
  if (!/^\d{1,32}$/.test(academicWarningRoleId)) {
    throw new Error("NOVA_ACADEMIC_WARNING_ROLE_ID must contain only digits");
  }
  if (!/^\d{1,32}$/.test(academicProgramRoleId)) {
    throw new Error("NOVA_ACADEMIC_PROGRAM_ROLE_ID must contain only digits");
  }
  const workstudyBase =
    env.NOVA_WORKSTUDY_BASE_URL?.trim() || academicBase;
  const assertionTtlSeconds = integer(env, "NOVA_ASSERTION_TTL_SECONDS", 300, 60, 3600);
  const dataTokenTtlSeconds = integer(env, "NOVA_DATA_TOKEN_TTL_SECONDS", 90, 60, 120);
  const browserEnabled = boolean(env, "NOVA_BROWSER_ENABLED", false);
  let browser: AppConfig["browser"] = null;
  if (browserEnabled) {
    browser = {
      handoffTimeoutMs: integer(
        env,
        "NOVA_BROWSER_HANDOFF_TIMEOUT_MS",
        35_000,
        1000,
        120_000,
      ),
    };
  }
  return {
    listenHost: env.NOVA_LISTEN_HOST?.trim() || "0.0.0.0",
    listenPort: integer(
      env,
      "NOVA_PORT",
      publicBaseUrl.port ? Number(publicBaseUrl.port) : 3000,
      1,
      65535,
    ),
    publicBaseUrl,
    assertionIssuer:
      env.NOVA_ASSERTION_ISSUER?.trim() || new URL(publicBaseUrl).origin,
    databaseUrl: required(env, "NOVA_DATABASE_URL"),
    keyRing: createKeyRing(masterKey, env.NOVA_ASSERTION_KEY_ID?.trim() || undefined),
    assertionTtlSeconds,
    dataTokenTtlSeconds,
    agentSessionTtlSeconds: integer(
      env,
      "NOVA_AGENT_SESSION_TTL_SECONDS",
      30 * 24 * 60 * 60,
      300,
      365 * 24 * 60 * 60,
    ),
    oauthAccessTokenTtlSeconds: integer(
      env,
      "NOVA_OAUTH_ACCESS_TTL_SECONDS",
      3600,
      60,
      24 * 60 * 60,
    ),
    oauthRefreshTokenTtlSeconds: integer(
      env,
      "NOVA_OAUTH_REFRESH_TTL_SECONDS",
      30 * 24 * 60 * 60,
      3600,
      365 * 24 * 60 * 60,
    ),
    oauthCodeTtlSeconds: integer(env, "NOVA_OAUTH_CODE_TTL_SECONDS", 300, 30, 600),
    cookieSecure: boolean(env, "NOVA_COOKIE_SECURE", publicBaseUrl.protocol === "https:"),
    portalSessionTtlSeconds: integer(
      env,
      "NOVA_PORTAL_SESSION_TTL_SECONDS",
      12 * 60 * 60,
      300,
      30 * 24 * 60 * 60,
    ),
    cas: {
      baseUrl: casBaseUrl,
      serviceUrl,
      timeoutMs: integer(env, "NOVA_CAS_TIMEOUT_MS", 15_000, 1000, 120_000),
      keepaliveIntervalMs: integer(
        env,
        "NOVA_KEEPALIVE_INTERVAL_MS",
        6 * 60 * 60 * 1000,
        60_000,
        7 * 24 * 60 * 60 * 1000,
      ),
    },
    academic: academicBase
      ? {
          baseUrl: httpUrl(academicBase, "NOVA_ACADEMIC_BASE_URL"),
          roleId: academicRoleId,
          warningRoleId: academicWarningRoleId,
          programRoleId: academicProgramRoleId,
        }
      : null,
    workstudy: workstudyBase
      ? {
          baseUrl: httpUrl(workstudyBase, "NOVA_WORKSTUDY_BASE_URL"),
        }
      : null,
    browser,
  };
}
