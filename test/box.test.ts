import assert from "node:assert/strict";
import test from "node:test";
import {
  AppError,
  createKeyRing,
  createLogger,
  createSilentLogger,
  decryptSecret,
  type BoxConnection,
  type Clock,
} from "../src/core/api.js";
import {
  BoxClientError,
  BoxConnectionService,
  NjuBoxClient,
  SessionService,
  boxConnectionAad,
  type BoxClient,
  type BoxConnectionProvisioner,
  type BoxRepoApiToken,
  type BoxRepository,
} from "../src/auth/api.js";
import type { Store } from "../src/persistence/api.js";
import { user } from "./helpers.js";

const keyRing = createKeyRing(Buffer.alloc(32, 11));
const clock: Clock = { now: () => new Date("2026-12-22T01:00:00.000Z") };

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

interface CapturedRequest {
  url: URL;
  method: string;
  headers: Headers;
  body: string;
}

test("NjuBoxClient uses Seafile account, repository and folder APIs", async () => {
  const requests: CapturedRequest[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    requests.push({
      url,
      method,
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : "",
    });
    const path = url.pathname;
    if (method === "POST" && path === "/api2/auth-token/") {
      return jsonResponse({ token: "account-token" });
    }
    if (method === "GET" && path === "/api2/repos/") {
      return jsonResponse([{ id: "repo-1", name: "nova-file-relay" }]);
    }
    if (method === "POST" && path === "/api2/repos/") {
      return jsonResponse({ repo_id: "repo-2", repo_name: "nova-file-relay" });
    }
    if (
      method === "GET" &&
      path === "/api/v2.1/repos/repo-1/repo-api-tokens/"
    ) {
      return jsonResponse({
        repo_api_tokens: [
          {
            repo_id: "repo-1",
            app_name: "nova",
            permission: "rw",
            api_token: "repo-token",
          },
        ],
      });
    }
    if (
      method === "POST" &&
      path === "/api/v2.1/repos/repo-2/repo-api-tokens/"
    ) {
      return jsonResponse({
        repo_id: "repo-2",
        app_name: "nova",
        permission: "rw",
        api_token: "new-repo-token",
      });
    }
    if (method === "GET" && path === "/api/v2.1/via-repo-token/dir/") {
      return jsonResponse({
        dirent_list: [{ type: "file", name: "report.pdf", size: 3 }],
      });
    }
    if (method === "POST" && path === "/api/v2.1/via-repo-token/dir/") {
      return jsonResponse({
        type: "dir",
        obj_name: "nova-deliveries",
        parent_dir: "/",
      });
    }
    if (
      method === "GET" &&
      path === "/api/v2.1/via-repo-token/upload-link/"
    ) {
      return jsonResponse(
        "https://box.nju.edu.cn/seafhttp/upload-api/upload-token",
      );
    }
    if (
      method === "GET" &&
      path === "/api/v2.1/via-repo-token/download-link/"
    ) {
      return jsonResponse(
        "https://box.nju.edu.cn/seafhttp/files/download-token/report.pdf",
      );
    }
    if (method === "DELETE" && path === "/api/v2.1/via-repo-token/dir/") {
      return jsonResponse({ success: true });
    }
    throw new Error(`unexpected Box request: ${method} ${path}`);
  };
  const client = new NjuBoxClient({
    baseUrl: new URL("https://box.nju.edu.cn"),
    timeoutMs: 1000,
    fetch: fetchImpl,
  });

  const accountToken = await client.authenticate("20250001", "password-secret");
  const repositories = await client.listRepositories(accountToken);
  const createdRepository = await client.createRepository(
    accountToken,
    "nova-file-relay",
  );
  const tokens = await client.listRepoApiTokens(accountToken, "repo-1");
  const createdToken = await client.createRepoApiToken(
    accountToken,
    "repo-2",
    "nova",
    "rw",
  );
  const entries = await client.listDirectory(
    "repo-token",
    "/nova-deliveries/",
  );
  const createdDirectory = await client.createDirectory(
    "repo-token",
    "/nova-deliveries/fd_123456789012345678901234/",
  );
  const upload = await client.getUploadLink(
    "repo-token",
    "/nova-deliveries/fd_123456789012345678901234/",
  );
  const download = await client.getDownloadLink(
    "repo-token",
    "/nova-deliveries/fd_123456789012345678901234/report.pdf",
  );
  await client.deleteDirectory(
    "repo-token",
    "/nova-deliveries/fd_123456789012345678901234/",
  );

  assert.equal(accountToken, "account-token");
  assert.deepEqual(repositories, [
    { repoId: "repo-1", repoName: "nova-file-relay" },
  ]);
  assert.deepEqual(createdRepository, {
    repoId: "repo-2",
    repoName: "nova-file-relay",
  });
  assert.deepEqual(tokens, [
    {
      repoId: "repo-1",
      appName: "nova",
      permission: "rw",
      token: "repo-token",
    },
  ]);
  assert.deepEqual(createdToken, {
    repoId: "repo-2",
    appName: "nova",
    permission: "rw",
    token: "new-repo-token",
  });
  assert.deepEqual(entries, [
    { type: "file", name: "report.pdf", size: 3 },
  ]);
  assert.deepEqual(createdDirectory, {
    name: "nova-deliveries",
    parentDir: "/",
  });
  assert.equal(
    upload,
    "https://box.nju.edu.cn/seafhttp/upload-api/upload-token",
  );
  assert.equal(
    download,
    "https://box.nju.edu.cn/seafhttp/files/download-token/report.pdf",
  );

  const authRequest = requests[0]!;
  assert.equal(authRequest.url.pathname, "/api2/auth-token/");
  assert.equal(
    authRequest.headers.get("content-type"),
    "application/x-www-form-urlencoded",
  );
  assert.deepEqual(
    Object.fromEntries(new URLSearchParams(authRequest.body)),
    { username: "20250001", password: "password-secret" },
  );

  const listRepos = requests[1]!;
  assert.equal(listRepos.url.searchParams.get("type"), "mine");
  assert.equal(listRepos.headers.get("authorization"), "Token account-token");

  const createRepo = requests[2]!;
  assert.equal(createRepo.url.searchParams.get("from"), "web");
  assert.equal(createRepo.headers.get("authorization"), "Token account-token");
  assert.deepEqual(JSON.parse(createRepo.body), {
    name: "nova-file-relay",
    desc: "Nova file delivery",
  });

  const createToken = requests[4]!;
  assert.equal(
    createToken.headers.get("authorization"),
    "Token account-token",
  );
  assert.deepEqual(JSON.parse(createToken.body), {
    app_name: "nova",
    permission: "rw",
  });

  const listDirectory = requests[5]!;
  assert.equal(listDirectory.headers.get("authorization"), "Token repo-token");
  assert.equal(
    listDirectory.url.searchParams.get("path"),
    "/nova-deliveries/",
  );

  const createDirectory = requests[6]!;
  assert.equal(
    createDirectory.url.searchParams.get("path"),
    "/nova-deliveries/fd_123456789012345678901234/",
  );
  assert.deepEqual(JSON.parse(createDirectory.body), { operation: "mkdir" });

  const uploadLink = requests[7]!;
  assert.equal(uploadLink.url.searchParams.get("from"), "api");
  assert.equal(
    uploadLink.url.searchParams.get("path"),
    "/nova-deliveries/fd_123456789012345678901234/",
  );

  const downloadLink = requests[8]!;
  assert.equal(
    downloadLink.url.searchParams.get("path"),
    "/nova-deliveries/fd_123456789012345678901234/report.pdf",
  );
  assert.equal(requests[9]?.method, "DELETE");
  assert.equal(requests[9]?.headers.get("authorization"), "Token repo-token");
});

test("NjuBoxClient maps Box errors without exposing upstream bodies", async () => {
  const clientFor = (fetchImpl: typeof fetch) =>
    new NjuBoxClient({
      baseUrl: new URL("https://box.nju.edu.cn"),
      timeoutMs: 1000,
      fetch: fetchImpl,
    });

  const invalidLogin = clientFor(async () => new Response("upstream-secret", { status: 400 }));
  await assert.rejects(
    () => invalidLogin.authenticate("20250001", "password-secret"),
    (error: unknown) =>
      error instanceof BoxClientError &&
      error.kind === "unauthorized" &&
      error.status === 400 &&
      !error.message.includes("upstream-secret"),
  );

  for (const [status, kind] of [
    [401, "unauthorized"],
    [403, "forbidden"],
    [404, "not_found"],
    [409, "conflict"],
    [429, "rate_limited"],
    [503, "unavailable"],
  ] as const) {
    const client = clientFor(
      async () => new Response("upstream-secret", { status }),
    );
    await assert.rejects(
      () => client.listRepositories("account-token"),
      (error: unknown) =>
        error instanceof BoxClientError &&
        error.kind === kind &&
        !error.message.includes("upstream-secret"),
    );
  }

  const redirect = clientFor(
    async () =>
      new Response(null, {
        status: 302,
        headers: { location: "https://evil.example" },
      }),
  );
  await assert.rejects(
    () => redirect.listRepositories("account-token"),
    (error: unknown) =>
      error instanceof BoxClientError && error.kind === "unavailable",
  );

  const invalidJson = clientFor(async () =>
    new Response("{\"unexpected\":true}", {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
  await assert.rejects(
    () => invalidJson.listRepositories("account-token"),
    (error: unknown) =>
      error instanceof BoxClientError && error.kind === "invalid",
  );

  const oversized = clientFor(async () =>
    new Response("x".repeat(1024 * 1024 + 1), { status: 200 }),
  );
  await assert.rejects(
    () => oversized.listRepositories("account-token"),
    (error: unknown) =>
      error instanceof BoxClientError && error.kind === "invalid",
  );
});

class ProvisioningBox implements BoxClient {
  readonly calls: string[] = [];
  repositories: BoxRepository[] = [];
  tokens: BoxRepoApiToken[] = [];
  createdRepository: BoxRepository = {
    repoId: "repo-created",
    repoName: "nova-file-relay",
  };
  createdToken: BoxRepoApiToken = {
    repoId: "repo-created",
    appName: "nova",
    permission: "rw",
    token: "created-repo-token",
  };
  authError: Error | null = null;

  async authenticate(username: string, password: string): Promise<string> {
    this.calls.push(`auth:${username}:${password}`);
    if (this.authError) throw this.authError;
    return "account-token";
  }

  async listRepositories(accountToken: string): Promise<BoxRepository[]> {
    this.calls.push(`list-repos:${accountToken}`);
    return this.repositories.map((repository) => ({ ...repository }));
  }

  async createRepository(
    accountToken: string,
    name: string,
  ): Promise<BoxRepository> {
    this.calls.push(`create-repo:${accountToken}:${name}`);
    this.repositories.push({ ...this.createdRepository });
    return { ...this.createdRepository };
  }

  async listRepoApiTokens(
    accountToken: string,
    repoId: string,
  ): Promise<BoxRepoApiToken[]> {
    this.calls.push(`list-tokens:${accountToken}:${repoId}`);
    return this.tokens.map((token) => ({ ...token }));
  }

  async createRepoApiToken(
    accountToken: string,
    repoId: string,
    appName: string,
    permission: "rw",
  ): Promise<BoxRepoApiToken> {
    this.calls.push(
      `create-token:${accountToken}:${repoId}:${appName}:${permission}`,
    );
    const created = { ...this.createdToken, repoId };
    this.tokens.push(created);
    return { ...created };
  }

  async listDirectory(): Promise<[]> {
    throw new Error("unused");
  }

  async createDirectory(): Promise<{ name: string | null; parentDir: string | null }> {
    throw new Error("unused");
  }

  async getUploadLink(): Promise<string> {
    throw new Error("unused");
  }

  async getDownloadLink(): Promise<string> {
    throw new Error("unused");
  }

  async deleteDirectory(): Promise<void> {
    throw new Error("unused");
  }
}

class MemoryConnectionStore {
  connection: BoxConnection | null = null;
  readonly failures: string[] = [];

  async getBoxConnection(): Promise<BoxConnection | null> {
    return this.connection ? { ...this.connection } : null;
  }

  async saveBoxConnection(input: {
    userId: string;
    repoId: string;
    tokenEnvelope: string;
    now: Date;
  }): Promise<BoxConnection> {
    this.connection = {
      userId: input.userId,
      status: "connected",
      repoId: input.repoId,
      tokenEnvelope: input.tokenEnvelope,
      connectedAt: input.now,
      lastAttemptAt: input.now,
      lastErrorCode: null,
      updatedAt: input.now,
    };
    return { ...this.connection };
  }

  async recordBoxConnectionFailure(input: {
    userId: string;
    errorCode: string;
    now: Date;
  }): Promise<BoxConnection> {
    this.failures.push(input.errorCode);
    this.connection = {
      userId: input.userId,
      status: "failed",
      repoId: null,
      tokenEnvelope: null,
      connectedAt: null,
      lastAttemptAt: input.now,
      lastErrorCode: input.errorCode,
      updatedAt: input.now,
    };
    return { ...this.connection };
  }

  async recordBoxConnectionAttemptFailure(input: {
    userId: string;
    errorCode: string;
    now: Date;
  }): Promise<BoxConnection | null> {
    if (this.connection?.status === "connected") return null;
    return this.recordBoxConnectionFailure(input);
  }

  async deleteBoxConnection(): Promise<void> {
    this.connection = null;
  }
}

function connectionService(
  box: BoxClient,
  store: MemoryConnectionStore,
  logger = createSilentLogger(),
): BoxConnectionService {
  return new BoxConnectionService({
    store: store as unknown as Store,
    keyRing,
    clock,
    logger,
    box,
  });
}

test("BoxConnectionService reuses the relay repository and rw token", async () => {
  const box = new ProvisioningBox();
  box.repositories = [{ repoId: "repo-1", repoName: "nova-file-relay" }];
  box.tokens = [
    {
      repoId: "repo-1",
      appName: "nova",
      permission: "rw",
      token: "repo-secret",
    },
  ];
  const store = new MemoryConnectionStore();
  const logLines: string[] = [];
  const logger = createLogger((line) => logLines.push(line));
  const service = connectionService(box, store, logger);

  await service.provision(user.id, "20250001", "password-secret");
  await service.provision(user.id, "20250001", "password-secret");

  assert.equal(await service.state(user.id), "connected");
  assert.deepEqual(await service.getAccess(user.id), {
    repoId: "repo-1",
    token: "repo-secret",
  });
  assert.equal(
    box.calls.filter((call) => call.startsWith("create-")).length,
    0,
  );
  assert.ok(box.calls.includes("auth:20250001:password-secret"));

  const connection = store.connection!;
  assert.equal(connection.repoId, "repo-1");
  assert.ok(connection.tokenEnvelope);
  assert.ok(!connection.tokenEnvelope.includes("repo-secret"));
  assert.ok(!connection.tokenEnvelope.includes("account-token"));
  assert.equal(
    decryptSecret(
      keyRing.boxToken,
      connection.tokenEnvelope,
      boxConnectionAad(user.id, "repo-1"),
    ),
    "repo-secret",
  );
  assert.throws(() =>
    decryptSecret(
      keyRing.boxToken,
      connection.tokenEnvelope!,
      boxConnectionAad(user.id, "repo-2"),
    ),
  );
  const logs = logLines.join("\n");
  assert.ok(!logs.includes("password-secret"));
  assert.ok(!logs.includes("account-token"));
  assert.ok(!logs.includes("repo-secret"));
});

test("BoxConnectionService preserves an existing connection when a later login attempt fails", async () => {
  const box = new ProvisioningBox();
  box.repositories = [{ repoId: "repo-1", repoName: "nova-file-relay" }];
  box.tokens = [
    {
      repoId: "repo-1",
      appName: "nova",
      permission: "rw",
      token: "repo-secret",
    },
  ];
  const store = new MemoryConnectionStore();
  const service = connectionService(box, store);

  await service.provision(user.id, "20250001", "password-secret");
  box.authError = new BoxClientError("unavailable", 503);
  await service.provision(user.id, "20250001", "password-secret");

  assert.equal(await service.state(user.id), "connected");
  assert.deepEqual(await service.getAccess(user.id), {
    repoId: "repo-1",
    token: "repo-secret",
  });
  assert.deepEqual(store.failures, []);
  assert.equal(
    box.calls.filter((call) => call.startsWith("auth:")).length,
    2,
  );
});

test("BoxConnectionService creates missing repository and rw token", async () => {
  const box = new ProvisioningBox();
  box.createdRepository = { repoId: "repo-2", repoName: "nova-file-relay" };
  box.createdToken = {
    repoId: "repo-2",
    appName: "nova",
    permission: "rw",
    token: "new-repo-secret",
  };
  const store = new MemoryConnectionStore();
  const service = connectionService(box, store);

  await service.provision(user.id, "20250001", "password-secret");

  assert.ok(box.calls.includes("create-repo:account-token:nova-file-relay"));
  assert.ok(
    box.calls.includes("create-token:account-token:repo-2:nova:rw"),
  );
  assert.equal(
    decryptSecret(
      keyRing.boxToken,
      store.connection!.tokenEnvelope!,
      boxConnectionAad(user.id, "repo-2"),
    ),
    "new-repo-secret",
  );
});

test("BoxConnectionService records safe failures without leaking credentials", async () => {
  const wrongPermissionBox = new ProvisioningBox();
  wrongPermissionBox.repositories = [
    { repoId: "repo-1", repoName: "nova-file-relay" },
  ];
  wrongPermissionBox.tokens = [
    {
      repoId: "repo-1",
      appName: "nova",
      permission: "r",
      token: "read-only-secret",
    },
  ];
  const wrongPermissionStore = new MemoryConnectionStore();
  const wrongPermissionLogs: string[] = [];
  await connectionService(
    wrongPermissionBox,
    wrongPermissionStore,
    createLogger((line) => wrongPermissionLogs.push(line)),
  ).provision(user.id, "20250001", "password-secret");
  assert.deepEqual(wrongPermissionStore.failures, [
    "BOX_TOKEN_PERMISSION_INVALID",
  ]);
  assert.equal(
    (await connectionService(wrongPermissionBox, wrongPermissionStore).state(
      user.id,
    )),
    "failed",
  );
  assert.ok(!wrongPermissionLogs.join("\n").includes("read-only-secret"));

  const unavailableBox = new ProvisioningBox();
  unavailableBox.authError = new BoxClientError("unavailable", 503);
  const unavailableStore = new MemoryConnectionStore();
  await connectionService(unavailableBox, unavailableStore).provision(
    user.id,
    "20250001",
    "password-secret",
  );
  assert.deepEqual(unavailableStore.failures, ["BOX_UNAVAILABLE"]);

  const unexpectedBox = new ProvisioningBox();
  unexpectedBox.authError = new Error("raw password-secret account-token");
  const unexpectedStore = new MemoryConnectionStore();
  const unexpectedLogs: string[] = [];
  await connectionService(
    unexpectedBox,
    unexpectedStore,
    createLogger((line) => unexpectedLogs.push(line)),
  ).provision(user.id, "20250001", "password-secret");
  assert.deepEqual(unexpectedStore.failures, ["BOX_INTERNAL"]);
  assert.ok(!unexpectedLogs.join("\n").includes("password-secret"));
  assert.ok(!unexpectedLogs.join("\n").includes("account-token"));
});

test("BoxConnectionService rejects unreadable or revoked tokens", async () => {
  const box = new ProvisioningBox();
  const store = new MemoryConnectionStore();
  await store.saveBoxConnection({
    userId: user.id,
    repoId: "repo-1",
    tokenEnvelope: "broken",
    now: clock.now(),
  });
  const service = connectionService(box, store);
  await assert.rejects(
    () => service.getAccess(user.id),
    (error: unknown) =>
      error instanceof AppError && error.code === "BOX_NOT_CONNECTED",
  );
  assert.equal(await service.state(user.id), "failed");
  assert.ok(store.failures.includes("BOX_TOKEN_UNREADABLE"));

  const restored = new MemoryConnectionStore();
  const restoredService = connectionService(box, restored);
  box.repositories = [{ repoId: "repo-1", repoName: "nova-file-relay" }];
  box.tokens = [
    {
      repoId: "repo-1",
      appName: "nova",
      permission: "rw",
      token: "repo-secret",
    },
  ];
  await restoredService.provision(user.id, "20250001", "password-secret");
  await restoredService.markRejected(user.id, "BOX_TOKEN_REJECTED");
  await assert.rejects(
    () => restoredService.getAccess(user.id),
    (error: unknown) =>
      error instanceof AppError && error.code === "BOX_NOT_CONNECTED",
  );
  await restoredService.remove(user.id);
  assert.equal(await restoredService.state(user.id), "disconnected");
});

test("browser and Agent logins provision Box without letting failure block login", async () => {
  assert.ok(keyRing.castgc);
  const now = clock.now();
  const events: string[] = [];
  const agentSession = {
    id: "transport-1",
    tokenHash: "unused",
    userId: null,
    agentId: null,
    clientName: "test-agent",
    createdAt: now,
    lastSeenAt: null,
    expiresAt: new Date(now.getTime() + 60_000),
    revokedAt: null,
  };
  const agent = {
    id: "agent-1",
    userId: user.id,
    clientName: "test-agent",
    createdAt: now,
  };
  const store = {
    findOrCreateUser: async (input: { njuSub: string }) => {
      events.push(`user:${input.njuSub}`);
      return user;
    },
    activateNjuSession: async (input: {
      sessionId: string;
      userId: string;
      authTime: Date;
      now: Date;
    }) => {
      events.push(`activate:${input.userId}`);
      return {
        id: input.sessionId,
        userId: input.userId,
        status: "active" as const,
        authTime: input.authTime,
        lastCheckedAt: input.now,
        createdAt: input.now,
      };
    },
    getAgentSessionById: async () => ({ ...agentSession }),
    findOrCreateAgent: async () => ({ ...agent }),
    bindAgentSession: async (input: {
      id: string;
      userId: string;
      agentId: string;
      now: Date;
      expiresAt: Date;
    }) => {
      events.push(`bind:${input.userId}:${input.agentId}`);
      return {
        ...agentSession,
        userId: input.userId,
        agentId: input.agentId,
        expiresAt: input.expiresAt,
      };
    },
    expireNjuSession: async () => {
      events.push("expire");
    },
  } as unknown as Store;
  const provisioner: BoxConnectionProvisioner = {
    provision: async (userId, username, password) => {
      events.push(`box:${userId}:${username}:${password}`);
      throw new Error("Box unavailable with password-secret");
    },
    remove: async () => undefined,
    state: async () => "disconnected",
  };
  const sessions = new SessionService({
    store,
    cas: {
      login: async (username) => {
        events.push(`cas:${username}`);
        return {
          njuSub: "20250001",
          identity: { affiliation: ["student"] },
          castgc: "castgc-secret",
          authTime: now,
        };
      },
      check: async () => {
        throw new Error("unused");
      },
      issueServiceTicket: async () => {
        throw new Error("unused");
      },
    },
    keyRing,
    clock,
    logger: createSilentLogger(),
    assertionIssuer: "https://nova.example",
    assertionTtlSeconds: 300,
    dataTokenTtlSeconds: 90,
    agentSessionTtlSeconds: 3600,
    boxProvisioner: provisioner,
  });

  const browserLogin = await sessions.loginBrowser(
    "20250001",
    "password-secret",
  );
  assert.equal(browserLogin.user.id, user.id);
  assert.deepEqual(events, [
    "cas:20250001",
    "user:20250001",
    `activate:${user.id}`,
    `box:${user.id}:20250001:password-secret`,
  ]);

  events.length = 0;
  const agentLogin = await sessions.loginAgent(
    "transport-1",
    "20250001",
    "password-secret",
  );
  assert.equal(agentLogin.user.id, user.id);
  assert.deepEqual(events, [
    "cas:20250001",
    "user:20250001",
    `activate:${user.id}`,
    `bind:${user.id}:agent-1`,
    `box:${user.id}:20250001:password-secret`,
  ]);
  assert.ok(
    !events.slice(0, 4).some((event) => event.includes("password-secret")),
  );
});
