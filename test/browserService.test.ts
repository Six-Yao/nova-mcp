import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { BrowserError } from "../browser-service/src/errors.js";
import { createBrowserHttpServer } from "../browser-service/src/http.js";
import { BrowserSessionManager } from "../browser-service/src/session.js";
import { prepareTempDir } from "../browser-service/src/temp.js";
import type {
  BrowserActionResult,
  BrowserBackend,
  BrowserContextInput,
} from "../browser-service/src/types.js";

const limits = {
  maxLifetimeMs: 60_000,
  idleTtlMs: 10_000,
  heartbeatTimeoutMs: 5_000,
  maxActions: 3,
  maxResponseBytes: 1024 * 1024,
  actionTimeoutMs: 1000,
};

function createInput(sessionId: string, userId: string): BrowserContextInput {
  return {
    sessionId,
    userId,
    castgc: "secret",
    authOrigin: "https://auth.example",
    allowedOrigins: ["https://auth.example", "https://ehall.example"],
    limits,
  };
}

function setup(options: { maxConcurrentSessions?: number } = {}) {
  let now = 1_000_000;
  const events: string[] = [];
  const closed: Array<{
    sessionId: string;
    userId: string;
    reason: string;
  }> = [];
  const backend: BrowserBackend = {
    create: async (input) => ({
      action: async (action): Promise<BrowserActionResult> => {
        events.push(`action:${action.action}`);
        return { url: "https://ehall.example/app", title: "ok" };
      },
      close: async () => {
        events.push(`close:${input.sessionId}`);
      },
    }),
    shutdown: async () => {
      events.push("shutdown");
    },
  };
  const manager = new BrowserSessionManager({
    backend,
    maxConcurrentSessions: options.maxConcurrentSessions ?? 2,
    logger: {
      info: (_message, fields) => {
        if (fields?.reason) {
          closed.push({
            sessionId: String(fields.sessionId),
            userId: String(fields.userId),
            reason: String(fields.reason),
          });
        }
      },
      warn: () => undefined,
    },
    now: () => now,
  });
  return {
    manager,
    events,
    closed,
    advance(milliseconds: number) {
      now += milliseconds;
    },
  };
}

test("browser session manager enforces one session per user and max actions", async () => {
  const { manager, events } = setup();
  await manager.create(createInput("nbs_aaaaaaaaaaaaaaaaaaaa", "user-1"));
  await assert.rejects(
    () => manager.create(createInput("nbs_bbbbbbbbbbbbbbbbbbbb", "user-1")),
    (error: unknown) =>
      error instanceof BrowserError && error.code === "RATE_LIMITED",
  );
  await manager.action("nbs_aaaaaaaaaaaaaaaaaaaa", { action: "snapshot" });
  await manager.action("nbs_aaaaaaaaaaaaaaaaaaaa", { action: "snapshot" });
  await manager.action("nbs_aaaaaaaaaaaaaaaaaaaa", { action: "snapshot" });
  await assert.rejects(
    () =>
      manager.action("nbs_aaaaaaaaaaaaaaaaaaaa", { action: "snapshot" }),
    (error: unknown) =>
      error instanceof BrowserError && error.code === "RATE_LIMITED",
  );
  assert.ok(events.includes("close:nbs_aaaaaaaaaaaaaaaaaaaa"));
});

test("browser session manager reserves concurrent creates for one user", async () => {
  let release: () => void = () => undefined;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const manager = new BrowserSessionManager({
    backend: {
      create: async () => {
        await blocked;
        return {
          action: async () => ({ url: "https://ehall.example/app" }),
          close: async () => undefined,
        };
      },
      shutdown: async () => undefined,
    },
    maxConcurrentSessions: 2,
    logger: { warn: () => undefined },
  });

  const first = manager.create(
    createInput("nbs_aaaaaaaaaaaaaaaaaaaa", "user-1"),
  );
  await assert.rejects(
    () =>
      manager.create(createInput("nbs_bbbbbbbbbbbbbbbbbbbb", "user-1")),
    (error: unknown) =>
      error instanceof BrowserError && error.code === "RATE_LIMITED",
  );
  release();
  await first;
  assert.equal(manager.size, 1);
});

test("browser session manager serializes concurrent actions", async () => {
  let release: () => void = () => undefined;
  let started: () => void = () => undefined;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const actionStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  const manager = new BrowserSessionManager({
    backend: {
      create: async () => ({
        action: async () => {
          started();
          await blocked;
          return { url: "https://ehall.example/app" };
        },
        close: async () => undefined,
      }),
      shutdown: async () => undefined,
    },
    maxConcurrentSessions: 1,
    logger: { warn: () => undefined },
  });
  await manager.create(createInput("nbs_aaaaaaaaaaaaaaaaaaaa", "user-1"));

  const first = manager.action("nbs_aaaaaaaaaaaaaaaaaaaa", {
    action: "snapshot",
  });
  await actionStarted;
  await assert.rejects(
    () =>
      manager.action("nbs_aaaaaaaaaaaaaaaaaaaa", {
        action: "snapshot",
      }),
    (error: unknown) =>
      error instanceof BrowserError && error.code === "RATE_LIMITED",
  );
  release();
  await first;
});

test("browser session manager rejects disallowed navigation before execution", async () => {
  const { manager, events } = setup();
  await manager.create(createInput("nbs_aaaaaaaaaaaaaaaaaaaa", "user-1"));
  await assert.rejects(
    () =>
      manager.action("nbs_aaaaaaaaaaaaaaaaaaaa", {
        action: "navigate",
        url: "https://evil.example/",
      }),
    (error: unknown) =>
      error instanceof BrowserError && error.code === "URL_NOT_ALLOWED",
  );
  assert.equal(events.some((event) => event.startsWith("action:")), false);
});

test("browser session manager hard-stops an action that ignores its timeout", async () => {
  const events: string[] = [];
  const closed: string[] = [];
  const manager = new BrowserSessionManager({
    backend: {
      create: async () => ({
        action: () => new Promise<BrowserActionResult>(() => undefined),
        close: async () => {
          events.push("close");
        },
      }),
      shutdown: async () => undefined,
    },
    maxConcurrentSessions: 1,
    logger: {
      info: (_message, fields) => {
        if (fields?.reason) closed.push(String(fields.reason));
      },
      warn: () => undefined,
    },
  });
  await manager.create({
    ...createInput("nbs_aaaaaaaaaaaaaaaaaaaa", "user-1"),
    limits: { ...limits, actionTimeoutMs: 10 },
  });

  await assert.rejects(
    () =>
      manager.action("nbs_aaaaaaaaaaaaaaaaaaaa", {
        action: "snapshot",
      }),
    (error: unknown) =>
      error instanceof BrowserError && error.code === "WAIT_TIMEOUT",
  );
  assert.deepEqual(events, ["close"]);
  assert.deepEqual(closed, ["action_timeout"]);
  assert.equal(manager.size, 0);
});

test("browser session manager reaps idle, heartbeat-lost and lifetime sessions", async () => {
  const idle = setup();
  await idle.manager.create(createInput("nbs_aaaaaaaaaaaaaaaaaaaa", "user-1"));
  idle.advance(10_001);
  await idle.manager.reap();
  assert.ok(idle.events.includes("close:nbs_aaaaaaaaaaaaaaaaaaaa"));
  assert.deepEqual(idle.closed, [
    {
      sessionId: "nbs_aaaaaaaaaaaaaaaaaaaa",
      userId: "user-1",
      reason: "idle_timeout",
    },
  ]);

  const heartbeat = setup();
  await heartbeat.manager.create(
    createInput("nbs_bbbbbbbbbbbbbbbbbbbb", "user-2"),
  );
  heartbeat.advance(5_001);
  await heartbeat.manager.reap();
  assert.ok(heartbeat.events.includes("close:nbs_bbbbbbbbbbbbbbbbbbbb"));
  assert.equal(heartbeat.closed[0]?.reason, "heartbeat_lost");

  const lifetime = setup();
  await lifetime.manager.create(
    createInput("nbs_cccccccccccccccccccc", "user-3"),
  );
  lifetime.advance(60_001);
  await lifetime.manager.reap();
  assert.ok(lifetime.events.includes("close:nbs_cccccccccccccccccccc"));
  assert.equal(lifetime.closed[0]?.reason, "max_lifetime");
});

test("browser session manager closes every context on shutdown", async () => {
  const { manager, events, closed } = setup({ maxConcurrentSessions: 2 });
  await manager.create(createInput("nbs_aaaaaaaaaaaaaaaaaaaa", "user-1"));
  await manager.create(createInput("nbs_bbbbbbbbbbbbbbbbbbbb", "user-2"));
  await manager.shutdown();
  assert.deepEqual(
    events.filter((event) => event.startsWith("close:")).sort(),
    ["close:nbs_aaaaaaaaaaaaaaaaaaaa", "close:nbs_bbbbbbbbbbbbbbbbbbbb"],
  );
  assert.equal(events.at(-1), "shutdown");
  assert.equal(manager.size, 0);
  assert.deepEqual(
    closed.map((entry) => entry.reason),
    ["shutdown", "shutdown"],
  );
});

test("browser service HTTP requires its private token", async () => {
  const { manager } = setup();
  const server = createBrowserHttpServer({
    manager,
    serviceToken: "service-token",
    logger: {
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const health = await fetch(`${base}/healthz`);
    assert.equal(health.status, 200);

    const unauthorized = await fetch(`${base}/v1/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(unauthorized.status, 401);
    assert.equal(
      ((await unauthorized.json()) as { error: { code: string } }).error.code,
      "AUTH_REQUIRED",
    );

    const authorized = await fetch(`${base}/v1/sessions`, {
      method: "POST",
      headers: {
        authorization: "Bearer service-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({}),
    });
    assert.equal(authorized.status, 400);
    assert.equal(
      ((await authorized.json()) as { error: { code: string } }).error.code,
      "INVALID_REQUEST",
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await manager.shutdown();
  }
});

test("browser temp setup clears stale profiles only in its dedicated directory", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "nova-browser-test-"));
  const other = await mkdtemp(path.join(tmpdir(), "nova-browser-other-"));
  const tempDir = path.join(root, "profiles");
  const environment = {
    TMPDIR: process.env.TMPDIR,
    TMP: process.env.TMP,
    TEMP: process.env.TEMP,
  };
  try {
    await mkdir(tempDir);
    await mkdir(path.join(tempDir, "playwright_chromiumdev_profile-stale"));
    await writeFile(path.join(tempDir, "stale-cookie"), "unused");
    await writeFile(path.join(other, "keep"), "unused");

    await assert.rejects(
      () => prepareTempDir(path.parse(root).root),
      /filesystem root/,
    );
    await prepareTempDir(tempDir);

    assert.deepEqual(await readdir(tempDir), []);
    assert.deepEqual(await readdir(other), ["keep"]);
    assert.equal(process.env.TMPDIR, tempDir);
  } finally {
    for (const [name, value] of Object.entries(environment)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
    await rm(other, { recursive: true, force: true });
  }
});

