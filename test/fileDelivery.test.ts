import assert from "node:assert/strict";
import test from "node:test";
import {
  AppError,
  FILE_DELIVERY_SCOPE,
  FILE_TOKEN_AUDIENCE,
  createKeyRing,
  createLogger,
  signJwt,
  type Clock,
  type FileDelivery,
  type ManagedMcp,
  type ManagedMcpInstallation,
  type User,
} from "../src/core/api.js";
import {
  BoxClientError,
  FileDeliveryCleaner,
  FileDeliveryService,
  sanitizeDeliveryFilename,
  type BoxClient,
  type BoxConnectionAccess,
  type BoxCreatedDirectory,
  type BoxCredentials,
  type BoxDirectoryEntry,
} from "../src/auth/api.js";
import type { Store } from "../src/persistence/api.js";
import { installation, njuSession, user } from "./helpers.js";

const keyRing = createKeyRing(Buffer.alloc(32, 12));
const ISSUER = "https://nova.example";
const BASE_TIME = new Date("2026-12-22T01:00:00.000Z");

const fileMcp: ManagedMcp = {
  id: installation.managedMcpId,
  slug: "file-relay",
  name: "File Relay",
  audience: "file-relay",
  upstreamUrl: "https://upstream.example/mcp",
  description: "",
  allowedScopes: [FILE_DELIVERY_SCOPE],
  requiredAttributes: {},
  status: "published",
  createdAt: BASE_TIME,
  updatedAt: BASE_TIME,
};

const fileInstallation: ManagedMcpInstallation = {
  ...installation,
  scopes: [FILE_DELIVERY_SCOPE],
};

function createClock(start = BASE_TIME): {
  clock: Clock;
  advance(ms: number): void;
} {
  let current = new Date(start.getTime());
  return {
    clock: { now: () => new Date(current.getTime()) },
    advance(ms: number) {
      current = new Date(current.getTime() + ms);
    },
  };
}

function fileToken(
  now: Date,
  overrides: Record<string, unknown> = {},
): string {
  const iat = Math.floor(now.getTime() / 1000);
  return signJwt(
    {
      iss: ISSUER,
      sub: user.id,
      aud: FILE_TOKEN_AUDIENCE,
      iat,
      exp: iat + 300,
      jti: "jti-test",
      scope: FILE_DELIVERY_SCOPE,
      nju_sub: user.njuSub,
      principal_kind: fileInstallation.principalKind,
      principal_id: fileInstallation.principalId,
      managed_mcp_id: fileMcp.id,
      installation_id: fileInstallation.id,
      ...overrides,
    },
    keyRing,
  );
}

class MemoryFileStore {
  readonly deliveries = new Map<string, FileDelivery>();
  private readonly leases = new Map<
    string,
    { owner: string | null; until: Date }
  >();
  cleanupCompleteOutcome: "lose-lease" | "already-done" | null = null;
  active = true;
  user: User | null = user;
  mcp: ManagedMcp | null = fileMcp;
  installation: ManagedMcpInstallation | null = fileInstallation;

  private copy(delivery: FileDelivery): FileDelivery {
    return {
      ...delivery,
      principal: { ...delivery.principal },
    };
  }

  async findUserById(id: string): Promise<User | null> {
    return this.user?.id === id ? this.user : null;
  }

  async requireActiveNjuSession(userId: string) {
    if (!this.active || this.user?.id !== userId) {
      throw new AppError("NO_ACTIVE_SESSION", "活跃会话不存在。");
    }
    return { ...njuSession, castgcEnvelope: "unused" };
  }

  async getInstallationById(id: string) {
    return this.installation?.id === id ? { ...this.installation } : null;
  }

  async getManagedMcpById(id: string) {
    return this.mcp?.id === id ? { ...this.mcp } : null;
  }

  async createFileDelivery(input: {
    id: string;
    userId: string;
    principal: FileDelivery["principal"];
    managedMcpId: string;
    installationId: string;
    filename: string;
    boxPath: string;
    expiresAt: Date;
    now: Date;
  }): Promise<FileDelivery> {
    const delivery: FileDelivery = {
      id: input.id,
      userId: input.userId,
      principal: { ...input.principal },
      managedMcpId: input.managedMcpId,
      installationId: input.installationId,
      filename: input.filename,
      boxPath: input.boxPath,
      createdAt: input.now,
      expiresAt: input.expiresAt,
      cleanupStatus: "active",
      cleanupAttempts: 0,
      cleanupErrorCode: null,
      deletedAt: null,
      updatedAt: input.now,
    };
    this.deliveries.set(delivery.id, delivery);
    return this.copy(delivery);
  }

  async getFileDeliveryForUser(
    userId: string,
    id: string,
  ): Promise<FileDelivery | null> {
    const delivery = this.deliveries.get(id);
    return delivery && delivery.userId === userId
      ? this.copy(delivery)
      : null;
  }

  async beginFileDeliveryCleanupForUser(input: {
    userId: string;
    id: string;
    leaseOwner: string;
    leaseMs: number;
    now: Date;
  }): Promise<FileDelivery | null> {
    const delivery = this.deliveries.get(input.id);
    const lease = this.leases.get(input.id);
    if (
      !delivery ||
      delivery.userId !== input.userId ||
      delivery.expiresAt.getTime() <= input.now.getTime() ||
      !(
        delivery.cleanupStatus === "active" ||
        (delivery.cleanupStatus === "pending" &&
          (!lease || lease.until.getTime() <= input.now.getTime()))
      )
    ) {
      return null;
    }
    const updated: FileDelivery = {
      ...delivery,
      cleanupStatus: "pending",
      cleanupAttempts: delivery.cleanupAttempts + 1,
      cleanupErrorCode: null,
      updatedAt: input.now,
    };
    this.deliveries.set(updated.id, updated);
    this.leases.set(input.id, {
      owner: input.leaseOwner,
      until: new Date(input.now.getTime() + input.leaseMs),
    });
    return this.copy(updated);
  }

  async leaseFileDeliveriesForCleanup(input: {
    now: Date;
    leaseOwner: string;
    leaseMs: number;
    limit: number;
  }): Promise<FileDelivery[]> {
    const due = [...this.deliveries.values()]
      .filter((delivery) => {
        const lease = this.leases.get(delivery.id);
        return (
          (delivery.cleanupStatus === "pending" &&
            (!lease || lease.until.getTime() <= input.now.getTime())) ||
          (delivery.cleanupStatus === "active" &&
            delivery.expiresAt.getTime() <= input.now.getTime())
        );
      })
      .sort(
        (left, right) =>
          left.expiresAt.getTime() - right.expiresAt.getTime(),
      )
      .slice(0, input.limit);
    return due.map((delivery) => {
      const updated: FileDelivery = {
        ...delivery,
        cleanupStatus: "pending",
        cleanupAttempts: delivery.cleanupAttempts + 1,
        cleanupErrorCode: null,
        updatedAt: input.now,
      };
      this.deliveries.set(updated.id, updated);
      this.leases.set(updated.id, {
        owner: input.leaseOwner,
        until: new Date(input.now.getTime() + input.leaseMs),
      });
      return this.copy(updated);
    });
  }

  async markFileDeliveryCleanupComplete(input: {
    id: string;
    leaseOwner: string;
    now: Date;
  }): Promise<boolean> {
    const delivery = this.deliveries.get(input.id);
    const lease = this.leases.get(input.id);
    if (
      !delivery ||
      delivery.cleanupStatus !== "pending" ||
      lease?.owner !== input.leaseOwner
    ) {
      return false;
    }
    if (this.cleanupCompleteOutcome === "lose-lease") {
      this.leases.set(input.id, {
        owner: "other-cleaner",
        until: new Date(input.now.getTime() + 60_000),
      });
      return false;
    }
    if (this.cleanupCompleteOutcome === "already-done") {
      this.deliveries.set(input.id, {
        ...delivery,
        cleanupStatus: "done",
        cleanupErrorCode: null,
        deletedAt: input.now,
        updatedAt: input.now,
      });
      this.leases.delete(input.id);
      return false;
    }
    this.deliveries.set(input.id, {
      ...delivery,
      cleanupStatus: "done",
      cleanupErrorCode: null,
      deletedAt: input.now,
      updatedAt: input.now,
    });
    this.leases.delete(input.id);
    return true;
  }

  async markFileDeliveryCleanupFailed(input: {
    id: string;
    leaseOwner: string;
    errorCode: string;
    now: Date;
    retryAt: Date;
  }): Promise<boolean> {
    const delivery = this.deliveries.get(input.id);
    const lease = this.leases.get(input.id);
    if (
      !delivery ||
      delivery.cleanupStatus !== "pending" ||
      lease?.owner !== input.leaseOwner
    ) {
      return false;
    }
    this.deliveries.set(input.id, {
      ...delivery,
      cleanupErrorCode: input.errorCode,
      updatedAt: input.now,
    });
    this.leases.set(input.id, { owner: null, until: input.retryAt });
    return true;
  }
}

class FakeDeliveryBox implements BoxClient {
  readonly calls: string[] = [];
  readonly directories = new Set<string>();
  readonly entries = new Map<string, BoxDirectoryEntry[]>();
  readonly downloadLinks: string[] = [];
  readonly renameOnCreate = new Set<string>();
  uploadLink =
    "https://box.nju.edu.cn/seafhttp/upload-api/upload-token?existing=1";
  deleteError: Error | null = null;
  downloadError: Error | null = null;

  async authenticate(): Promise<string> {
    throw new Error("unused");
  }

  async listRepositories(): Promise<[]> {
    throw new Error("unused");
  }

  async createRepository(): Promise<{ repoId: string; repoName: string }> {
    throw new Error("unused");
  }

  async listRepoApiTokens(): Promise<[]> {
    throw new Error("unused");
  }

  async createRepoApiToken(): Promise<never> {
    throw new Error("unused");
  }

  async listDirectory(
    _repoToken: string,
    path: string,
  ): Promise<BoxDirectoryEntry[]> {
    this.calls.push(`list:${path}`);
    if (!this.directories.has(path)) {
      throw new BoxClientError("not_found", 404);
    }
    return (this.entries.get(path) ?? []).map((entry) => ({ ...entry }));
  }

  async createDirectory(
    _repoToken: string,
    path: string,
  ): Promise<BoxCreatedDirectory> {
    this.calls.push(`mkdir:${path}`);
    const trimmed = path.replace(/\/+$/, "");
    const index = trimmed.lastIndexOf("/");
    const parentDir = index <= 0 ? "/" : trimmed.slice(0, index);
    const expectedName = trimmed.slice(index + 1);
    if (this.renameOnCreate.delete(path)) {
      const renamed = `${expectedName} (1)`;
      this.directories.add(path);
      this.directories.add(
        parentDir === "/" ? `/${renamed}/` : `${parentDir}/${renamed}/`,
      );
      return { name: renamed, parentDir };
    }
    this.directories.add(path);
    return {
      name: expectedName,
      parentDir,
    };
  }

  async getUploadLink(_repoToken: string, path: string): Promise<string> {
    this.calls.push(`upload-link:${path}`);
    return this.uploadLink;
  }

  async getDownloadLink(_repoToken: string, path: string): Promise<string> {
    this.calls.push(`download-link:${path}`);
    if (this.downloadError) throw this.downloadError;
    return (
      this.downloadLinks.shift() ??
      `https://box.nju.edu.cn/seafhttp/files/default/${encodeURIComponent(path)}`
    );
  }

  async deleteDirectory(_repoToken: string, path: string): Promise<void> {
    this.calls.push(`delete:${path}`);
    if (this.deleteError) throw this.deleteError;
    if (!this.directories.delete(path)) {
      throw new BoxClientError("not_found", 404);
    }
    this.entries.delete(path);
  }
}

class FakeBoxAccess implements BoxConnectionAccess {
  credentials: BoxCredentials | null = {
    repoId: "repo-1",
    token: "repo-secret",
  };
  readonly rejected: string[] = [];

  async getAccess(): Promise<BoxCredentials> {
    if (!this.credentials) {
      throw new AppError(
        "BOX_NOT_CONNECTED",
        "Box 文件交付尚未开通或授权已失效。",
      );
    }
    return { ...this.credentials };
  }

  async markRejected(userId: string, errorCode: string): Promise<void> {
    this.rejected.push(`${userId}:${errorCode}`);
    this.credentials = null;
  }
}

function setup() {
  const time = createClock();
  const store = new MemoryFileStore();
  const box = new FakeDeliveryBox();
  const access = new FakeBoxAccess();
  const logLines: string[] = [];
  const logger = createLogger((line) => logLines.push(line));
  const service = new FileDeliveryService({
    store: store as unknown as Store,
    box,
    boxConnections: access,
    keyRing,
    clock: time.clock,
    logger,
    assertionIssuer: ISSUER,
  });
  const cleaner = new FileDeliveryCleaner({
    store: store as unknown as Store,
    box,
    boxConnections: access,
    clock: time.clock,
    logger,
  });
  return { time, store, box, access, logger, logLines, service, cleaner };
}

async function createDelivery(
  fixture: ReturnType<typeof setup>,
  filename = "report.pdf",
): Promise<{ delivery: FileDelivery; token: string }> {
  const token = fileToken(fixture.time.clock.now());
  const created = await fixture.service.create({ token, filename });
  const delivery = fixture.store.deliveries.get(created.deliveryId)!;
  fixture.box.entries.set(delivery.boxPath, [
    { type: "file", name: created.filename, size: 3 },
  ]);
  return {
    delivery: fixture.store.deliveries.get(created.deliveryId)!,
    token,
  };
}

function hasCode(code: string) {
  return (error: unknown) =>
    error instanceof AppError && error.code === code;
}

test("delivery filenames are normalized and restricted to safe display names", () => {
  assert.equal(sanitizeDeliveryFilename("  e\u0301.pdf  "), "é.pdf");
  assert.equal(sanitizeDeliveryFilename("a".repeat(255)), "a".repeat(255));

  for (const value of [
    null,
    undefined,
    42,
    "",
    "   ",
    ".",
    "..",
    "a/b.pdf",
    "a\\b.pdf",
    "a\u0000b.pdf",
    "a\u007fb.pdf",
    "a\u0085b.pdf",
    "a".repeat(256),
    "é".repeat(128),
  ]) {
    assert.throws(
      () => sanitizeDeliveryFilename(value),
      hasCode("INVALID_INPUT"),
    );
  }
});

test("file creation uses a fixed Box directory and directory-scoped upload link", async () => {
  const fixture = setup();
  const now = fixture.time.clock.now();
  const token = fileToken(now);
  const result = await fixture.service.create({
    token,
    filename: "  e\u0301.pdf  ",
    requestId: "req-create",
  });

  assert.match(result.deliveryId, /^fd_[A-Za-z0-9_-]{16,64}$/);
  assert.equal(result.filename, "é.pdf");
  const expectedPath = `/nova-deliveries/${result.deliveryId}/`;
  assert.equal(
    fixture.store.deliveries.get(result.deliveryId)?.boxPath,
    expectedPath,
  );
  assert.ok(fixture.box.calls.includes("list:/nova-deliveries/"));
  assert.ok(fixture.box.calls.includes("mkdir:/nova-deliveries/"));
  assert.ok(fixture.box.calls.includes(`mkdir:${expectedPath}`));
  assert.ok(fixture.box.calls.includes(`upload-link:${expectedPath}`));
  assert.ok(
    !fixture.box.calls.some((call) => call.includes("é.pdf")),
  );

  const uploadUrl = new URL(result.upload.url);
  assert.equal(uploadUrl.searchParams.get("parent_dir"), null);
  assert.equal(uploadUrl.searchParams.get("existing"), "1");
  assert.equal(result.upload.method, "POST");
  assert.equal(result.upload.formField, "file");
  assert.equal(result.upload.fields.parent_dir, expectedPath);
  assert.equal(
    result.upload.expiresAt,
    new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
  );
  assert.ok(!fixture.logLines.join("\n").includes("é.pdf"));
  assert.ok(!fixture.logLines.join("\n").includes("repo-secret"));
});

test("file creation cleans up a concurrently renamed directory artifact", async () => {
  const fixture = setup();
  fixture.box.renameOnCreate.add("/nova-deliveries/");

  const result = await fixture.service.create({
    token: fileToken(fixture.time.clock.now()),
    filename: "report.pdf",
  });

  assert.equal(
    fixture.store.deliveries.get(result.deliveryId)?.boxPath,
    `/nova-deliveries/${result.deliveryId}/`,
  );
  assert.ok(fixture.box.calls.includes("delete:/nova-deliveries (1)/"));
  assert.ok(
    fixture.box.directories.has(
      `/nova-deliveries/${result.deliveryId}/`,
    ),
  );
});

test("file control plane rechecks token, session, installation, MCP and scope", async () => {
  const fixture = setup();
  const now = fixture.time.clock.now();
  const valid = fileToken(now);

  await assert.rejects(
    () =>
      fixture.service.create({
        token: fileToken(now, { aud: "nova-data" }),
        filename: "report.pdf",
      }),
    hasCode("AUTH_REQUIRED"),
  );
  await assert.rejects(
    () =>
      fixture.service.create({
        token: fileToken(now, {
          iat: Math.floor(now.getTime() / 1000) - 900,
          exp: Math.floor(now.getTime() / 1000) - 300,
        }),
        filename: "report.pdf",
      }),
    hasCode("AUTH_REQUIRED"),
  );
  await assert.rejects(
    () =>
      fixture.service.create({
        token: fileToken(now, { scope: "nju-academic:read" }),
        filename: "report.pdf",
      }),
    hasCode("SCOPE_REQUIRED"),
  );
  await assert.rejects(
    () =>
      fixture.service.create({
        token: fileToken(now, { principal_id: "other-principal" }),
        filename: "report.pdf",
      }),
    hasCode("ACCESS_DENIED"),
  );

  fixture.store.active = false;
  await assert.rejects(
    () => fixture.service.create({ token: valid, filename: "report.pdf" }),
    hasCode("ACCESS_DENIED"),
  );
  fixture.store.active = true;

  fixture.store.installation = {
    ...fileInstallation,
    revokedAt: now,
  };
  await assert.rejects(
    () => fixture.service.create({ token: valid, filename: "report.pdf" }),
    hasCode("ACCESS_DENIED"),
  );

  fixture.store.installation = {
    ...fileInstallation,
    scopes: ["nju-academic:read"],
  };
  await assert.rejects(
    () => fixture.service.create({ token: valid, filename: "report.pdf" }),
    hasCode("SCOPE_REQUIRED"),
  );

  fixture.store.installation = fileInstallation;
  fixture.store.mcp = { ...fileMcp, status: "disabled" };
  await assert.rejects(
    () => fixture.service.create({ token: valid, filename: "report.pdf" }),
    hasCode("ACCESS_DENIED"),
  );
});

test("download re-signs a single-file Box link and maps Box failures", async () => {
  const fixture = setup();
  const { delivery, token } = await createDelivery(fixture);
  fixture.box.downloadLinks.push(
    "https://box.nju.edu.cn/seafhttp/files/first/report.pdf",
    "https://box.nju.edu.cn/seafhttp/files/second/report.pdf",
  );

  const first = await fixture.service.download({
    token,
    deliveryId: delivery.id,
  });
  const second = await fixture.service.download({
    token,
    deliveryId: delivery.id,
  });
  assert.equal(
    first.download.url,
    "https://box.nju.edu.cn/seafhttp/files/first/report.pdf",
  );
  assert.equal(
    second.download.url,
    "https://box.nju.edu.cn/seafhttp/files/second/report.pdf",
  );
  assert.equal(first.download.method, "GET");
  assert.equal(first.download.singleUse, true);
  assert.equal(first.filename, "report.pdf");
  assert.equal(
    fixture.box.calls.filter(
      (call) => call === `download-link:${delivery.boxPath}report.pdf`,
    ).length,
    2,
  );

  fixture.box.downloadError = new BoxClientError("not_found", 404);
  await assert.rejects(
    () => fixture.service.download({ token, deliveryId: delivery.id }),
    hasCode("NOT_FOUND"),
  );

  fixture.box.downloadError = new BoxClientError("unauthorized", 401);
  await assert.rejects(
    () => fixture.service.download({ token, deliveryId: delivery.id }),
    hasCode("BOX_NOT_CONNECTED"),
  );
  assert.deepEqual(fixture.access.rejected, [
    `${user.id}:BOX_TOKEN_REJECTED`,
  ]);
  fixture.box.downloadError = null;
});

test("delete stops service immediately, deletes the directory and retries failures", async () => {
  const fixture = setup();
  const now = fixture.time.clock.now();

  const first = await createDelivery(fixture, "first.pdf");
  await fixture.service.remove({
    token: fileToken(now),
    deliveryId: first.delivery.id,
  });
  assert.equal(
    fixture.store.deliveries.get(first.delivery.id)?.cleanupStatus,
    "done",
  );
  assert.ok(fixture.box.calls.includes(`delete:${first.delivery.boxPath}`));
  const callsAfterDelete = fixture.box.calls.length;
  await fixture.service.remove({
    token: fileToken(now),
    deliveryId: first.delivery.id,
  });
  assert.equal(fixture.box.calls.length, callsAfterDelete);

  const secondToken = fileToken(now);
  const second = await fixture.service.create({
    token: secondToken,
    filename: "second.pdf",
  });
  fixture.box.deleteError = new BoxClientError("unavailable", 503);
  await assert.rejects(
    () =>
      fixture.service.remove({
        token: secondToken,
        deliveryId: second.deliveryId,
      }),
    hasCode("UPSTREAM_UNAVAILABLE"),
  );
  const failed = fixture.store.deliveries.get(second.deliveryId)!;
  assert.equal(failed.cleanupStatus, "pending");
  assert.equal(failed.cleanupErrorCode, "UPSTREAM_UNAVAILABLE");
  assert.equal(failed.cleanupAttempts, 1);
  assert.equal(failed.deletedAt, null);
  assert.ok(!fixture.logLines.join("\n").includes("second.pdf"));

  await assert.rejects(
    () =>
      fixture.service.remove({
        token: secondToken,
        deliveryId: second.deliveryId,
      }),
    hasCode("UPSTREAM_UNAVAILABLE"),
  );
  assert.equal(
    fixture.store.deliveries.get(second.deliveryId)?.cleanupAttempts,
    1,
  );

  fixture.time.advance(60_001);
  fixture.box.deleteError = null;
  await fixture.service.remove({
    token: fileToken(fixture.time.clock.now()),
    deliveryId: second.deliveryId,
  });
  const cleaned = fixture.store.deliveries.get(second.deliveryId)!;
  assert.equal(cleaned.cleanupStatus, "done");
  assert.equal(cleaned.cleanupAttempts, 2);
  assert.ok(cleaned.deletedAt);

  const thirdToken = fileToken(fixture.time.clock.now());
  const third = await fixture.service.create({
    token: thirdToken,
    filename: "third.pdf",
  });
  fixture.box.directories.delete(
    `/nova-deliveries/${third.deliveryId}/`,
  );
  await fixture.service.remove({
    token: thirdToken,
    deliveryId: third.deliveryId,
  });
  assert.equal(
    fixture.store.deliveries.get(third.deliveryId)?.cleanupStatus,
    "done",
  );
});

test("delete respects cleanup lease ownership before reporting success", async () => {
  const fixture = setup();
  const lost = await createDelivery(fixture, "lost.pdf");
  fixture.store.cleanupCompleteOutcome = "lose-lease";
  await assert.rejects(
    () =>
      fixture.service.remove({
        token: fileToken(fixture.time.clock.now()),
        deliveryId: lost.delivery.id,
      }),
    hasCode("UPSTREAM_UNAVAILABLE"),
  );
  assert.equal(
    fixture.store.deliveries.get(lost.delivery.id)?.cleanupStatus,
    "pending",
  );
  assert.ok(
    !fixture.logLines.join("\n").includes("lost.pdf"),
  );

  const alreadyDone = await createDelivery(fixture, "done.pdf");
  fixture.store.cleanupCompleteOutcome = "already-done";
  await fixture.service.remove({
    token: fileToken(fixture.time.clock.now()),
    deliveryId: alreadyDone.delivery.id,
  });
  assert.equal(
    fixture.store.deliveries.get(alreadyDone.delivery.id)?.cleanupStatus,
    "done",
  );
});

test("cleaner deletes expired directories, treats 404 as success and retries with backoff", async () => {
  const success = setup();
  const created = await success.service.create({
    token: fileToken(success.time.clock.now()),
    filename: "expired.pdf",
  });
  success.time.advance(31 * 60 * 1000);
  assert.deepEqual(await success.cleaner.runOnce(), {
    attempted: 1,
    completed: 1,
    failed: 0,
  });
  const cleaned = success.store.deliveries.get(created.deliveryId)!;
  assert.equal(cleaned.cleanupStatus, "done");
  assert.equal(cleaned.cleanupAttempts, 1);
  assert.ok(cleaned.deletedAt);
  assert.ok(
    success.box.calls.includes(
      `delete:/nova-deliveries/${created.deliveryId}/`,
    ),
  );

  const retry = setup();
  const retried = await retry.service.create({
    token: fileToken(retry.time.clock.now()),
    filename: "retry.pdf",
  });
  retry.time.advance(31 * 60 * 1000);
  retry.box.deleteError = new BoxClientError("unavailable", 503);
  assert.deepEqual(await retry.cleaner.runOnce(), {
    attempted: 1,
    completed: 0,
    failed: 1,
  });
  assert.equal(
    retry.store.deliveries.get(retried.deliveryId)?.cleanupStatus,
    "pending",
  );
  assert.equal(
    retry.store.deliveries.get(retried.deliveryId)?.cleanupErrorCode,
    "UPSTREAM_UNAVAILABLE",
  );
  assert.deepEqual(await retry.cleaner.runOnce(), {
    attempted: 0,
    completed: 0,
    failed: 0,
  });
  retry.time.advance(60_001);
  retry.box.deleteError = null;
  assert.deepEqual(await retry.cleaner.runOnce(), {
    attempted: 1,
    completed: 1,
    failed: 0,
  });
  assert.equal(
    retry.store.deliveries.get(retried.deliveryId)?.cleanupStatus,
    "done",
  );
  assert.equal(
    retry.store.deliveries.get(retried.deliveryId)?.cleanupAttempts,
    2,
  );

  const missingDirectory = setup();
  const missing = await missingDirectory.service.create({
    token: fileToken(missingDirectory.time.clock.now()),
    filename: "missing.pdf",
  });
  missingDirectory.time.advance(31 * 60 * 1000);
  missingDirectory.box.directories.delete(
    `/nova-deliveries/${missing.deliveryId}/`,
  );
  assert.deepEqual(await missingDirectory.cleaner.runOnce(), {
    attempted: 1,
    completed: 1,
    failed: 0,
  });
  assert.equal(
    missingDirectory.store.deliveries.get(missing.deliveryId)?.cleanupStatus,
    "done",
  );

  const disconnected = setup();
  const waiting = await disconnected.service.create({
    token: fileToken(disconnected.time.clock.now()),
    filename: "waiting.pdf",
  });
  disconnected.time.advance(31 * 60 * 1000);
  disconnected.access.credentials = null;
  assert.deepEqual(await disconnected.cleaner.runOnce(), {
    attempted: 1,
    completed: 0,
    failed: 1,
  });
  assert.equal(
    disconnected.store.deliveries.get(waiting.deliveryId)?.cleanupErrorCode,
    "BOX_NOT_CONNECTED",
  );
});

test("cleaner does not count a lost cleanup lease as completed", async () => {
  const fixture = setup();
  const created = await fixture.service.create({
    token: fileToken(fixture.time.clock.now()),
    filename: "lease.pdf",
  });
  fixture.time.advance(31 * 60 * 1000);
  fixture.store.cleanupCompleteOutcome = "lose-lease";

  assert.deepEqual(await fixture.cleaner.runOnce(), {
    attempted: 1,
    completed: 0,
    failed: 1,
  });
  assert.equal(
    fixture.store.deliveries.get(created.deliveryId)?.cleanupStatus,
    "pending",
  );
  assert.ok(
    fixture.logLines.some((line) => line.includes("CLEANUP_LEASE_LOST")),
  );
  assert.ok(!fixture.logLines.join("\n").includes("lease.pdf"));
});

test("file control plane fails fast while Box is disconnected", async () => {
  const fixture = setup();
  fixture.access.credentials = null;
  await assert.rejects(
    () =>
      fixture.service.create({
        token: fileToken(fixture.time.clock.now()),
        filename: "report.pdf",
      }),
    hasCode("BOX_NOT_CONNECTED"),
  );

  fixture.access.credentials = { repoId: "repo-1", token: "repo-secret" };
  const { token, delivery } = await createDelivery(fixture);
  fixture.access.credentials = null;
  await assert.rejects(
    () => fixture.service.download({ token, deliveryId: delivery.id }),
    hasCode("BOX_NOT_CONNECTED"),
  );
});
