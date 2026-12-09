import { createBrowserHttpServer } from "./http.js";
import { PlaywrightBackend } from "./playwright.js";
import { BrowserSessionManager } from "./session.js";

interface Logger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

function logger(): Logger {
  const write = (level: string, message: string, fields?: Record<string, unknown>) => {
    process.stdout.write(
      `${JSON.stringify({
        time: new Date().toISOString(),
        level,
        message,
        ...(fields ?? {}),
      })}\n`,
    );
  };
  return {
    info: (message, fields) => write("info", message, fields),
    warn: (message, fields) => write("warn", message, fields),
    error: (message, fields) => write("error", message, fields),
  };
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function integer(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

async function main(): Promise<void> {
  const log = logger();
  const serviceToken = required("BROWSER_SERVICE_TOKEN");
  if (serviceToken.length < 32) {
    throw new Error("BROWSER_SERVICE_TOKEN must contain at least 32 characters");
  }
  const host = process.env.BROWSER_LISTEN_HOST?.trim() || "0.0.0.0";
  const port = integer("BROWSER_PORT", 3000, 1, 65535);
  const maxConcurrentSessions = integer(
    "BROWSER_MAX_CONCURRENT_SESSIONS",
    8,
    1,
    64,
  );
  const reaperIntervalMs = integer(
    "BROWSER_REAPER_INTERVAL_MS",
    15_000,
    1000,
    60_000,
  );
  const tempDir = process.env.BROWSER_TMP_DIR?.trim();
  const backend = new PlaywrightBackend(tempDir ? { tempDir } : {});
  await backend.initialize();
  const manager = new BrowserSessionManager({
    backend,
    maxConcurrentSessions,
    logger: log,
  });
  const server = createBrowserHttpServer({
    manager,
    serviceToken,
    logger: log,
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  log.info("browser service listening", { host, port });

  const reaper = setInterval(() => {
    void manager.reap().catch((error) => {
      log.error("browser reaper failed", { error: String(error) });
    });
  }, reaperIntervalMs);
  reaper.unref();

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info("browser service shutting down", { signal });
    clearInterval(reaper);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await manager.shutdown();
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

void main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
