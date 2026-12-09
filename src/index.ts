import {
  AppError,
  BROWSER_SCOPE,
  createLogger,
  isValidScope,
  loadConfig,
  systemClock,
  type Logger,
} from "./core/api.js";
import {
  createPool,
  createStore,
  runMigrations,
  type Store,
} from "./persistence/api.js";
import {
  AuthenticatedSessionAccess,
  KeepaliveService,
  NjuCasClient,
  SessionService,
} from "./auth/api.js";
import { OAuthService } from "./oauth/api.js";
import { PortalCookieCodec } from "./portal/api.js";
import { ManagedMcpProxy, McpTools } from "./mcp/api.js";
import { BrowserService, HttpBrowserClient } from "./browser/api.js";
import {
  AcademicAdapter,
  DataPlane,
  DataRegistry,
  WorkstudyAdapter,
} from "./data/api.js";
import { createHttpServer } from "./server/api.js";
import type { AppConfig } from "./core/api.js";

function buildServices(config: AppConfig, store: Store, logger: Logger) {
  const clock = systemClock;
  const cas = new NjuCasClient({
    baseUrl: config.cas.baseUrl,
    serviceUrl: config.cas.serviceUrl,
    timeoutMs: config.cas.timeoutMs,
    logger,
  });
  let oauth: OAuthService;
  let sessions: SessionService;
  const browser = config.browser
    ? new BrowserService({
        enabled: true,
        mcpSlug: config.browser.mcpSlug,
        allowedOrigins: config.browser.allowedOrigins,
        authOrigin: config.browser.authOrigin,
        keyRing: config.keyRing,
        clock,
        logger,
        access: {
          authorize: (input) => sessions.authorize(input),
        },
        client: new HttpBrowserClient({
          baseUrl: config.browser.serviceUrl,
          serviceToken: config.browser.serviceToken,
          logger,
        }),
        audit: store,
        assertionIssuer: config.assertionIssuer,
        tokenTtlSeconds: config.browser.tokenTtlSeconds,
        sessionTtlSeconds: config.browser.sessionTtlSeconds,
        idleTtlSeconds: config.browser.idleTtlSeconds,
        heartbeatSeconds: config.browser.heartbeatSeconds,
        reaperIntervalMs: config.browser.reaperIntervalMs,
        maxActions: config.browser.maxActions,
        maxResponseBytes: config.browser.maxResponseBytes,
        maxConcurrentSessions: config.browser.maxConcurrentSessions,
      })
    : null;
  sessions = new SessionService({
    store,
    cas,
    keyRing: config.keyRing,
    clock,
    logger,
    assertionIssuer: config.assertionIssuer,
    assertionTtlSeconds: config.assertionTtlSeconds,
    dataTokenTtlSeconds: config.dataTokenTtlSeconds,
    agentSessionTtlSeconds: config.agentSessionTtlSeconds,
    browserEnabled: browser !== null,
    ...(browser ? { browserMcpSlug: config.browser!.mcpSlug } : {}),
    oauthAdmin: {
      revokeUser: (userId) => oauth.revokeUser(userId),
      revokeClient: (userId, clientId) => oauth.revokeClient(userId, clientId),
    },
    ...(browser ? { browserSessions: browser } : {}),
  });
  const sessionAccess = new AuthenticatedSessionAccess({
    store,
    keyRing: config.keyRing,
    timeoutMs: config.cas.timeoutMs,
    casBaseUrl: config.cas.baseUrl,
  });
  const registry = new DataRegistry([
    new AcademicAdapter({
      baseUrl: config.academic?.baseUrl ?? null,
      roleId: config.academic?.roleId ?? "20230211151103310",
      warningRoleId:
        config.academic?.warningRoleId ?? "20220913102717892",
      programRoleId:
        config.academic?.programRoleId ?? "20220913102717892",
      sessions: sessionAccess,
    }),
    new WorkstudyAdapter({
      baseUrl: config.workstudy?.baseUrl ?? null,
      sessions: sessionAccess,
    }),
  ]);
  oauth = new OAuthService({
    store,
    keyRing: config.keyRing,
    clock,
    logger,
    sessionLookup: sessions,
    publicBaseUrl: config.publicBaseUrl,
    accessTokenTtlSeconds: config.oauthAccessTokenTtlSeconds,
    refreshTokenTtlSeconds: config.oauthRefreshTokenTtlSeconds,
    codeTtlSeconds: config.oauthCodeTtlSeconds,
    supportedScopes: [
      ...registry.scopes(),
      ...(browser ? [BROWSER_SCOPE] : []),
    ],
  });
  const data = new DataPlane({
    store,
    registry,
    sessions: sessionAccess,
    keyRing: config.keyRing,
    clock,
    logger,
    assertionIssuer: config.assertionIssuer,
  });
  return {
    sessions,
    oauth,
    data,
    keepalive: new KeepaliveService({
      store,
      cas,
      keyRing: config.keyRing,
      clock,
      logger,
      intervalMs: config.cas.keepaliveIntervalMs,
      ...(browser ? { browserSessions: browser } : {}),
    }),
    browser,
    server: createHttpServer({
      config,
      logger,
      clock,
      sessions,
      oauth,
      portalCookie: new PortalCookieCodec(config.keyRing.cookieHmac, clock),
      tools: new McpTools(sessions, logger, {
        oauthScopes: oauth,
        ...(browser ? { browserTokens: browser } : {}),
      }),
      proxy: new ManagedMcpProxy({
        store,
        sessions,
        keyRing: config.keyRing,
        clock,
        logger,
        ...(browser ? { browserTokens: browser } : {}),
      }),
      data,
      browser,
    }),
  };
}

function requiredArg(args: Map<string, string>, name: string): string {
  const value = args.get(name)?.trim();
  if (!value) throw new AppError("INVALID_INPUT", `缺少 --${name}。`);
  return value;
}

function parseArgs(argv: string[]): Map<string, string> {
  const args = new Map<string, string>();
  const values = argv.filter((value) => value !== "--");
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]!;
    if (!value.startsWith("--")) {
      throw new AppError("INVALID_INPUT", `无法识别的参数：${value}`);
    }
    const name = value.slice(2);
    const next = values[index + 1];
    if (!next || next.startsWith("--")) {
      throw new AppError("INVALID_INPUT", `--${name} 缺少值。`);
    }
    args.set(name, next);
    index += 1;
  }
  return args;
}

function parseAttributes(value: string | undefined): Record<string, string[]> {
  if (!value) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new AppError("INVALID_INPUT", "--attributes 必须是 JSON 对象。");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AppError("INVALID_INPUT", "--attributes 必须是 JSON 对象。");
  }
  const output: Record<string, string[]> = {};
  for (const [key, entry] of Object.entries(parsed)) {
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(key)) {
      throw new AppError("INVALID_INPUT", `属性名不合法：${key}`);
    }
    const list =
      typeof entry === "string"
        ? [entry]
        : Array.isArray(entry) && entry.every((item) => typeof item === "string")
          ? entry
          : null;
    if (!list || list.length === 0 || list.some((item) => item.length > 200)) {
      throw new AppError("INVALID_INPUT", `属性 ${key} 的值必须是字符串或非空字符串数组。`);
    }
    output[key] = [...new Set(list)];
  }
  return output;
}

async function registerMcp(store: Store, argv: string[]): Promise<void> {
  const args = parseArgs(argv);
  const slug = requiredArg(args, "slug");
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) {
    throw new AppError("INVALID_INPUT", "slug 格式不正确。");
  }
  const audience = requiredArg(args, "audience");
  if (audience.length > 200) {
    throw new AppError("INVALID_INPUT", "audience 最长 200 字符。");
  }
  const upstream = new URL(requiredArg(args, "url"));
  if (upstream.protocol !== "https:" && upstream.protocol !== "http:") {
    throw new AppError("INVALID_INPUT", "url 必须使用 http 或 https。");
  }
  const scopes = (args.get("scopes") ?? "")
    .split(/[,\s]+/)
    .filter(Boolean);
  if (scopes.length > 32 || scopes.some((scope) => !isValidScope(scope))) {
    throw new AppError("INVALID_INPUT", "scopes 格式不正确或超过 32 个。");
  }
  const status = args.get("status") ?? "published";
  if (status !== "published" && status !== "disabled") {
    throw new AppError("INVALID_INPUT", "status 只能是 published 或 disabled。");
  }
  try {
    const mcp = await store.upsertManagedMcp({
      slug,
      name: requiredArg(args, "name"),
      audience,
      upstreamUrl: upstream.toString(),
      description: args.get("description") ?? "",
      allowedScopes: [...new Set(scopes)],
      requiredAttributes: parseAttributes(args.get("attributes")),
      status,
      now: systemClock.now(),
    });
    process.stdout.write(`registered ${mcp.slug} (${mcp.id})\n`);
  } catch (error) {
    if (typeof error === "object" && error && "code" in error && error.code === "23505") {
      throw new AppError("INVALID_INPUT", "slug 或 audience 已被其他 MCP 使用。");
    }
    throw error;
  }
}

async function main(): Promise<void> {
  const mode = process.argv[2];
  const config = loadConfig();
  const logger = createLogger();
  const pool = createPool(config.databaseUrl);
  const store = createStore(pool);
  try {
    if (mode === "db:migrate") {
      await runMigrations(pool, { logger });
      process.stdout.write("database migrations applied\n");
      await store.close();
      return;
    }
    if (mode === "mcp:register") {
      await registerMcp(store, process.argv.slice(3));
      await store.close();
      return;
    }
    if (mode) {
      throw new AppError("INVALID_INPUT", `未知命令：${mode}`);
    }

    await runMigrations(pool, { logger });
    const services = buildServices(config, store, logger);
    await new Promise<void>((resolve, reject) => {
      services.server.once("error", reject);
      services.server.listen(config.listenPort, config.listenHost, () => resolve());
    });
    logger.info("nova listening", {
      host: config.listenHost,
      port: config.listenPort,
      baseUrl: config.publicBaseUrl.toString(),
    });
    services.browser?.start();

    const keepaliveTimer = setInterval(() => {
      void services.keepalive.runOnce(20).catch((error) => {
        logger.error("keepalive cycle failed", { error });
      });
    }, 60_000);
    keepaliveTimer.unref();

    let shuttingDown = false;
    const shutdown = async (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info("nova shutting down", { signal });
      clearInterval(keepaliveTimer);
      await services.browser?.stop();
      await new Promise<void>((resolve) => services.server.close(() => resolve()));
      await store.close();
    };
    process.once("SIGINT", () => void shutdown("SIGINT"));
    process.once("SIGTERM", () => void shutdown("SIGTERM"));
  } catch (error) {
    logger.error("nova failed", { error });
    await store.close();
    throw error;
  }
}

void main().catch((error) => {
  const appError = error instanceof AppError ? error : null;
  process.stderr.write(
    `${appError ? `${appError.code}: ${appError.message}` : String(error)}\n`,
  );
  process.exitCode = 1;
});
