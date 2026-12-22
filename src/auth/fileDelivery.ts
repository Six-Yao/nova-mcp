import {
  AppError,
  FILE_DELIVERY_SCOPE,
  FILE_TOKEN_AUDIENCE,
  isScopeSubset,
  parseScopes,
  randomId,
  randomToken,
  verifyJwt,
  type Clock,
  type FileDelivery,
  type KeyRing,
  type Logger,
  type Principal,
} from "../core/api.js";
import type { Store } from "../persistence/api.js";
import {
  BoxClientError,
  type BoxClient,
} from "./box.js";
import type {
  BoxConnectionAccess,
  BoxCredentials,
} from "./boxConnection.js";

const DELIVERY_ROOT = "/nova-deliveries/";
const DELIVERY_ID_PREFIX = "fd_";
const DELIVERY_TTL_MS = 30 * 60 * 1000;
const BOX_LINK_TTL_MS = 60 * 60 * 1000;
const CLEANUP_LEASE_MS = 60_000;
const CLEANUP_RETRY_MS = 60_000;
const MAX_FILENAME_BYTES = 255;

export interface FileDeliveryServiceOptions {
  store: Store;
  box: BoxClient;
  boxConnections: BoxConnectionAccess;
  keyRing: KeyRing;
  clock: Clock;
  logger: Logger;
  assertionIssuer: string;
}

export interface CreateFileDeliveryInput {
  token: string;
  filename: unknown;
  requestId?: string;
}

export interface CreateFileDeliveryResult {
  deliveryId: string;
  filename: string;
  upload: {
    url: string;
    method: "POST";
    formField: "file";
    fields: {
      parent_dir: string;
    };
    expiresAt: string;
  };
}

export interface DownloadFileDeliveryInput {
  token: string;
  deliveryId: string;
  requestId?: string;
}

export interface DownloadFileDeliveryResult {
  deliveryId: string;
  filename: string;
  download: {
    url: string;
    method: "GET";
    expiresAt: string;
    singleUse: true;
  };
}

export interface RemoveFileDeliveryInput {
  token: string;
  deliveryId: string;
  requestId?: string;
}

interface FileDeliveryContext {
  userId: string;
  principal: Principal;
  managedMcpId: string;
  installationId: string;
  requestId?: string;
}

interface BoxFailure {
  error: AppError;
  errorCode: string;
}

export interface FileDeliveryCleanerOptions {
  store: Store;
  box: BoxClient;
  boxConnections: BoxConnectionAccess;
  clock: Clock;
  logger: Logger;
}

export interface FileDeliveryCleanupResult {
  attempted: number;
  completed: number;
  failed: number;
}

function invalidInput(message: string): AppError {
  return new AppError("INVALID_INPUT", message);
}

function notFound(): AppError {
  return new AppError("NOT_FOUND", "文件交付不存在。");
}

function accessDenied(): AppError {
  return new AppError("ACCESS_DENIED", "南京大学会话或交付授权已失效。");
}

function boxNotConnected(): AppError {
  return new AppError(
    "BOX_NOT_CONNECTED",
    "Box 文件交付尚未开通或授权已失效，请重新登录 Nova。",
  );
}

function scopeRequired(): AppError {
  return new AppError("SCOPE_REQUIRED", `需要 ${FILE_DELIVERY_SCOPE}。`);
}

export function sanitizeDeliveryFilename(value: unknown): string {
  if (typeof value !== "string") {
    throw invalidInput("filename 必须是字符串。");
  }
  const name = value.normalize("NFC").trim();
  if (!name || name === "." || name === "..") {
    throw invalidInput("filename 格式不正确。");
  }
  if (/[\\/]/.test(name)) {
    throw invalidInput("filename 不能包含路径分隔符。");
  }
  if (/[\u0000-\u001F\u007F-\u009F]/.test(name)) {
    throw invalidInput("filename 不能包含控制字符。");
  }
  if (Buffer.byteLength(name, "utf8") > MAX_FILENAME_BYTES) {
    throw invalidInput("filename 不能超过 255 字节。");
  }
  return name;
}

function withoutTrailingSlash(path: string): string {
  return path === "/" ? "/" : path.replace(/\/+$/, "");
}

function parentDirectory(path: string): string {
  const trimmed = withoutTrailingSlash(path);
  const index = trimmed.lastIndexOf("/");
  return index <= 0 ? "/" : trimmed.slice(0, index);
}

function directoryName(path: string): string {
  const trimmed = withoutTrailingSlash(path);
  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
}

function childDirectory(parent: string, name: string): string {
  return parent === "/" ? `/${name}/` : `${parent}/${name}/`;
}

function isRenameArtifact(name: string, expectedName: string): boolean {
  return (
    name !== expectedName &&
    name.startsWith(`${expectedName} (`) &&
    name.endsWith(")") &&
    !/[\\/]/.test(name)
  );
}

function cleanupRetryAt(now: Date): Date {
  return new Date(now.getTime() + CLEANUP_RETRY_MS);
}

function deliveryLogFields(
  context: FileDeliveryContext,
  deliveryId: string | undefined,
  status: string,
  errorCode?: string,
): Record<string, unknown> {
  return {
    ...(context.requestId ? { requestId: context.requestId } : {}),
    ...(deliveryId ? { deliveryId } : {}),
    userId: context.userId,
    principalKind: context.principal.kind,
    principalId: context.principal.id,
    managedMcpId: context.managedMcpId,
    status,
    ...(errorCode ? { errorCode } : {}),
  };
}

async function classifyBoxFailure(
  boxConnections: BoxConnectionAccess,
  userId: string,
  error: unknown,
  notFoundError?: AppError,
): Promise<BoxFailure> {
  if (error instanceof AppError) {
    return { error, errorCode: error.code };
  }
  if (error instanceof BoxClientError) {
    if (error.kind === "not_found" && notFoundError) {
      return { error: notFoundError, errorCode: notFoundError.code };
    }
    if (error.kind === "unauthorized" || error.kind === "forbidden") {
      await boxConnections.markRejected(userId, "BOX_TOKEN_REJECTED");
      return { error: boxNotConnected(), errorCode: "BOX_TOKEN_REJECTED" };
    }
    return {
      error: new AppError("UPSTREAM_UNAVAILABLE", "Box 服务暂时不可用。"),
      errorCode: "UPSTREAM_UNAVAILABLE",
    };
  }
  return {
    error: new AppError("INTERNAL", "服务器内部错误。", {
      expose: false,
      cause: error,
    }),
    errorCode: "INTERNAL",
  };
}

export class FileDeliveryService {
  constructor(private readonly options: FileDeliveryServiceOptions) {}

  async create(input: CreateFileDeliveryInput): Promise<CreateFileDeliveryResult> {
    const context = await this.authorize(input.token, input.requestId);
    const filename = sanitizeDeliveryFilename(input.filename);
    const access = await this.requireBoxAccess(context);
    const now = this.options.clock.now();
    const deliveryId = `${DELIVERY_ID_PREFIX}${randomToken(18)}`;
    const boxPath = `${DELIVERY_ROOT}${deliveryId}/`;
    await this.options.store.createFileDelivery({
      id: deliveryId,
      userId: context.userId,
      principal: context.principal,
      managedMcpId: context.managedMcpId,
      installationId: context.installationId,
      filename,
      boxPath,
      expiresAt: new Date(now.getTime() + DELIVERY_TTL_MS),
      now,
    });

    try {
      await this.ensureDirectory(access.token, DELIVERY_ROOT);
      await this.ensureDirectory(access.token, boxPath);
      const uploadLink = await this.options.box.getUploadLink(
        access.token,
        boxPath,
      );
      const linkExpiresAt = new Date(
        this.options.clock.now().getTime() + BOX_LINK_TTL_MS,
      );
      this.options.logger.info(
        "file delivery created",
        deliveryLogFields(context, deliveryId, "active"),
      );
      return {
        deliveryId,
        filename,
        upload: {
          url: uploadLink,
          method: "POST",
          formField: "file",
          fields: {
            parent_dir: boxPath,
          },
          expiresAt: linkExpiresAt.toISOString(),
        },
      };
    } catch (error) {
      const failure = await classifyBoxFailure(
        this.options.boxConnections,
        context.userId,
        error,
      );
      this.options.logger.warn(
        "file delivery create failed",
        deliveryLogFields(
          context,
          deliveryId,
          "error",
          failure.errorCode,
        ),
      );
      throw failure.error;
    }
  }

  async download(
    input: DownloadFileDeliveryInput,
  ): Promise<DownloadFileDeliveryResult> {
    const context = await this.authorize(input.token, input.requestId);
    const now = this.options.clock.now();
    const delivery = await this.loadOwnedDelivery(context, input.deliveryId);
    if (
      !delivery ||
      delivery.cleanupStatus !== "active" ||
      delivery.expiresAt.getTime() <= now.getTime()
    ) {
      throw notFound();
    }
    const access = await this.requireBoxAccess(context, delivery.id);
    let downloadLink: string;
    try {
      downloadLink = await this.options.box.getDownloadLink(
        access.token,
        `${delivery.boxPath}${delivery.filename}`,
      );
    } catch (error) {
      if (error instanceof BoxClientError && error.kind === "not_found") {
        throw notFound();
      }
      throw await this.failBox(error, context, delivery.id);
    }
    const linkExpiresAt = new Date(
      this.options.clock.now().getTime() + BOX_LINK_TTL_MS,
    );
    this.options.logger.info(
      "file delivery download issued",
      deliveryLogFields(context, delivery.id, "active"),
    );
    return {
      deliveryId: delivery.id,
      filename: delivery.filename,
      download: {
        url: downloadLink,
        method: "GET",
        expiresAt: linkExpiresAt.toISOString(),
        singleUse: true,
      },
    };
  }

  async remove(input: RemoveFileDeliveryInput): Promise<void> {
    const context = await this.authorize(input.token, input.requestId);
    const now = this.options.clock.now();
    const delivery = await this.loadOwnedDelivery(context, input.deliveryId);
    if (!delivery || delivery.expiresAt.getTime() <= now.getTime()) {
      throw notFound();
    }
    if (delivery.cleanupStatus === "done") return;

    const leaseOwner = randomId();
    const leased = await this.options.store.beginFileDeliveryCleanupForUser({
      userId: context.userId,
      id: delivery.id,
      leaseOwner,
      leaseMs: CLEANUP_LEASE_MS,
      now,
    });
    if (!leased) {
      const latest = await this.options.store.getFileDeliveryForUser(
        context.userId,
        delivery.id,
      );
      if (latest?.cleanupStatus === "done") return;
      throw new AppError(
        "UPSTREAM_UNAVAILABLE",
        "文件交付正在清理，请稍后重试。",
      );
    }

    let access: BoxCredentials;
    try {
      access = await this.options.boxConnections.getAccess(context.userId);
    } catch (error) {
      const failure = await classifyBoxFailure(
        this.options.boxConnections,
        context.userId,
        error,
      );
      const failedAt = this.options.clock.now();
      await this.recordCleanupFailure(
        context,
        delivery.id,
        leaseOwner,
        failure.errorCode,
        failedAt,
      );
      this.options.logger.warn(
        "file delivery delete failed",
        deliveryLogFields(
          context,
          delivery.id,
          "error",
          failure.errorCode,
        ),
      );
      throw failure.error;
    }

    try {
      await this.options.box.deleteDirectory(
        access.token,
        leased.boxPath,
      );
    } catch (error) {
      if (error instanceof BoxClientError && error.kind === "not_found") {
        await this.finishCleanup(
          context,
          delivery.id,
          leaseOwner,
          this.options.clock.now(),
        );
        return;
      }
      const failure = await classifyBoxFailure(
        this.options.boxConnections,
        context.userId,
        error,
      );
      const failedAt = this.options.clock.now();
      await this.recordCleanupFailure(
        context,
        delivery.id,
        leaseOwner,
        failure.errorCode,
        failedAt,
      );
      this.options.logger.warn(
        "file delivery delete failed",
        deliveryLogFields(
          context,
          delivery.id,
          "error",
          failure.errorCode,
        ),
      );
      throw failure.error;
    }

    await this.finishCleanup(
      context,
      delivery.id,
      leaseOwner,
      this.options.clock.now(),
    );
  }

  private async authorize(
    rawToken: string,
    requestId?: string,
  ): Promise<FileDeliveryContext> {
    let claims;
    try {
      claims = verifyJwt(rawToken, {
        publicKey: this.options.keyRing.assertionPublicKey,
        expectedAlgorithm: "EdDSA",
        expectedKeyId: this.options.keyRing.assertionKeyId,
        audience: FILE_TOKEN_AUDIENCE,
        issuer: this.options.assertionIssuer,
        clock: () => this.options.clock.now(),
      });
    } catch {
      throw new AppError("AUTH_REQUIRED", "file token 无效或已过期。");
    }
    if (
      typeof claims.sub !== "string" ||
      typeof claims.nju_sub !== "string" ||
      typeof claims.principal_kind !== "string" ||
      (claims.principal_kind !== "agent" &&
        claims.principal_kind !== "oauth_client") ||
      typeof claims.principal_id !== "string" ||
      typeof claims.managed_mcp_id !== "string" ||
      typeof claims.installation_id !== "string" ||
      typeof claims.scope !== "string" ||
      typeof claims.jti !== "string"
    ) {
      throw new AppError("AUTH_REQUIRED", "file token claims 不完整。");
    }
    let scopes: string[];
    try {
      scopes = parseScopes(claims.scope);
    } catch {
      throw new AppError("AUTH_REQUIRED", "file token scope 格式不正确。");
    }
    if (!scopes.includes(FILE_DELIVERY_SCOPE)) {
      throw scopeRequired();
    }

    const user = await this.options.store.findUserById(claims.sub);
    if (!user || user.njuSub !== claims.nju_sub) {
      throw accessDenied();
    }
    try {
      await this.options.store.requireActiveNjuSession(user.id);
    } catch (error) {
      if (error instanceof AppError && error.code === "NO_ACTIVE_SESSION") {
        throw accessDenied();
      }
      throw error;
    }
    const installation = await this.options.store.getInstallationById(
      claims.installation_id,
    );
    if (
      !installation ||
      installation.revokedAt ||
      installation.userId !== user.id ||
      installation.principalKind !== claims.principal_kind ||
      installation.principalId !== claims.principal_id ||
      installation.managedMcpId !== claims.managed_mcp_id
    ) {
      throw accessDenied();
    }
    if (!installation.scopes.includes(FILE_DELIVERY_SCOPE)) {
      throw scopeRequired();
    }
    if (!isScopeSubset(scopes, installation.scopes)) {
      throw accessDenied();
    }
    const mcp = await this.options.store.getManagedMcpById(
      claims.managed_mcp_id,
    );
    if (
      !mcp ||
      mcp.status !== "published" ||
      !mcp.allowedScopes.includes(FILE_DELIVERY_SCOPE)
    ) {
      throw new AppError("ACCESS_DENIED", "当前 MCP 不可使用文件交付。");
    }
    if (!isScopeSubset(installation.scopes, mcp.allowedScopes)) {
      throw accessDenied();
    }
    return {
      userId: user.id,
      principal: {
        kind: claims.principal_kind,
        id: claims.principal_id,
      },
      managedMcpId: claims.managed_mcp_id,
      installationId: claims.installation_id,
      ...(requestId ? { requestId } : {}),
    };
  }

  private async loadOwnedDelivery(
    context: FileDeliveryContext,
    deliveryId: string,
  ): Promise<FileDelivery | null> {
    const delivery = await this.options.store.getFileDeliveryForUser(
      context.userId,
      deliveryId,
    );
    if (
      !delivery ||
      delivery.managedMcpId !== context.managedMcpId ||
      delivery.installationId !== context.installationId ||
      delivery.principal.kind !== context.principal.kind ||
      delivery.principal.id !== context.principal.id
    ) {
      return null;
    }
    return delivery;
  }

  private async requireBoxAccess(
    context: FileDeliveryContext,
    deliveryId?: string,
  ) {
    try {
      return await this.options.boxConnections.getAccess(context.userId);
    } catch (error) {
      const failure = await classifyBoxFailure(
        this.options.boxConnections,
        context.userId,
        error,
      );
      this.options.logger.warn(
        "file delivery blocked",
        deliveryLogFields(context, deliveryId, "error", failure.errorCode),
      );
      throw failure.error;
    }
  }

  private async failBox(
    error: unknown,
    context: FileDeliveryContext,
    deliveryId: string,
  ): Promise<AppError> {
    const failure = await classifyBoxFailure(
      this.options.boxConnections,
      context.userId,
      error,
    );
    this.options.logger.warn(
      "file delivery failed",
      deliveryLogFields(context, deliveryId, "error", failure.errorCode),
    );
    return failure.error;
  }

  private async finishCleanup(
    context: FileDeliveryContext,
    deliveryId: string,
    leaseOwner: string,
    now: Date,
  ): Promise<void> {
    const recorded =
      await this.options.store.markFileDeliveryCleanupComplete({
        id: deliveryId,
        leaseOwner,
        now,
      });
    if (recorded) {
      this.options.logger.info(
        "file delivery deleted",
        deliveryLogFields(context, deliveryId, "done"),
      );
      return;
    }
    const latest = await this.options.store.getFileDeliveryForUser(
      context.userId,
      deliveryId,
    );
    if (latest?.cleanupStatus === "done") return;
    this.options.logger.warn(
      "file delivery cleanup lease lost",
      deliveryLogFields(
        context,
        deliveryId,
        "error",
        "CLEANUP_LEASE_LOST",
      ),
    );
    throw new AppError(
      "UPSTREAM_UNAVAILABLE",
      "文件交付正在清理，请稍后重试。",
    );
  }

  private async recordCleanupFailure(
    context: FileDeliveryContext,
    deliveryId: string,
    leaseOwner: string,
    errorCode: string,
    now: Date,
  ): Promise<void> {
    const recorded =
      await this.options.store.markFileDeliveryCleanupFailed({
        id: deliveryId,
        leaseOwner,
        errorCode,
        now,
        retryAt: cleanupRetryAt(now),
      });
    if (!recorded) {
      this.options.logger.warn(
        "file delivery cleanup lease lost",
        deliveryLogFields(
          context,
          deliveryId,
          "error",
          "CLEANUP_LEASE_LOST",
        ),
      );
    }
  }

  private async directoryExists(
    repoToken: string,
    path: string,
  ): Promise<boolean> {
    try {
      await this.options.box.listDirectory(repoToken, path);
      return true;
    } catch (error) {
      if (error instanceof BoxClientError && error.kind === "not_found") {
        return false;
      }
      throw error;
    }
  }

  private async ensureDirectory(
    repoToken: string,
    path: string,
  ): Promise<void> {
    if (await this.directoryExists(repoToken, path)) return;
    const expectedName = directoryName(path);
    let created;
    try {
      created = await this.options.box.createDirectory(repoToken, path);
    } catch (error) {
      if (
        error instanceof BoxClientError &&
        (error.kind === "conflict" || error.kind === "rejected") &&
        (await this.directoryExists(repoToken, path))
      ) {
        return;
      }
      throw error;
    }

    if (created.name && created.name !== expectedName) {
      await this.removeRenamedDirectory(
        repoToken,
        path,
        expectedName,
        created.name,
        created.parentDir,
      );
      if (await this.directoryExists(repoToken, path)) return;
      throw new BoxClientError("conflict");
    }
    if (created.name === expectedName) return;
    if (await this.directoryExists(repoToken, path)) return;
    throw new BoxClientError("conflict");
  }

  private async removeRenamedDirectory(
    repoToken: string,
    expectedPath: string,
    expectedName: string,
    actualName: string,
    actualParent: string | null,
  ): Promise<void> {
    if (!actualParent || !isRenameArtifact(actualName, expectedName)) return;
    const parent = parentDirectory(expectedPath);
    if (withoutTrailingSlash(actualParent) !== parent) return;
    try {
      await this.options.box.deleteDirectory(
        repoToken,
        childDirectory(parent, actualName),
      );
    } catch {
      // The unintended directory is never used even if cleanup must wait.
    }
  }
}

export class FileDeliveryCleaner {
  constructor(private readonly options: FileDeliveryCleanerOptions) {}

  async runOnce(limit = 20): Promise<FileDeliveryCleanupResult> {
    const leaseOwner = randomId();
    const deliveries = await this.options.store.leaseFileDeliveriesForCleanup({
      now: this.options.clock.now(),
      leaseOwner,
      leaseMs: CLEANUP_LEASE_MS,
      limit,
    });
    let completed = 0;
    let failed = 0;

    for (const delivery of deliveries) {
      const fields = (status: string, errorCode?: string) => ({
        deliveryId: delivery.id,
        userId: delivery.userId,
        principalKind: delivery.principal.kind,
        principalId: delivery.principal.id,
        managedMcpId: delivery.managedMcpId,
        status,
        ...(errorCode ? { errorCode } : {}),
      });

      let access: BoxCredentials;
      try {
        access = await this.options.boxConnections.getAccess(delivery.userId);
      } catch (error) {
        const failedAt = this.options.clock.now();
        const errorCode =
          error instanceof AppError ? error.code : "INTERNAL";
        const recorded = await this.options.store.markFileDeliveryCleanupFailed({
          id: delivery.id,
          leaseOwner,
          errorCode,
          now: failedAt,
          retryAt: cleanupRetryAt(failedAt),
        });
        this.options.logger.warn(
          recorded
            ? "file delivery cleanup failed"
            : "file delivery cleanup lease lost",
          fields("error", recorded ? errorCode : "CLEANUP_LEASE_LOST"),
        );
        failed += 1;
        continue;
      }

      try {
        await this.options.box.deleteDirectory(
          access.token,
          delivery.boxPath,
        );
        const recorded =
          await this.options.store.markFileDeliveryCleanupComplete({
          id: delivery.id,
          leaseOwner,
          now: this.options.clock.now(),
        });
        if (recorded) {
          this.options.logger.info(
            "file delivery cleaned",
            fields("done"),
          );
          completed += 1;
        } else {
          const latest = await this.options.store.getFileDeliveryForUser(
            delivery.userId,
            delivery.id,
          );
          if (latest?.cleanupStatus === "done") {
            completed += 1;
          } else {
            this.options.logger.warn(
              "file delivery cleanup lease lost",
              fields("error", "CLEANUP_LEASE_LOST"),
            );
            failed += 1;
          }
        }
      } catch (error) {
        if (error instanceof BoxClientError && error.kind === "not_found") {
          const recorded =
            await this.options.store.markFileDeliveryCleanupComplete({
            id: delivery.id,
            leaseOwner,
            now: this.options.clock.now(),
          });
          if (recorded) {
            this.options.logger.info(
              "file delivery cleaned",
              fields("done"),
            );
            completed += 1;
          } else {
            const latest = await this.options.store.getFileDeliveryForUser(
              delivery.userId,
              delivery.id,
            );
            if (latest?.cleanupStatus === "done") {
              completed += 1;
            } else {
              this.options.logger.warn(
                "file delivery cleanup lease lost",
                fields("error", "CLEANUP_LEASE_LOST"),
              );
              failed += 1;
            }
          }
          continue;
        }
        const classified = await classifyBoxFailure(
          this.options.boxConnections,
          delivery.userId,
          error,
        );
        const failedAt = this.options.clock.now();
        const recorded = await this.options.store.markFileDeliveryCleanupFailed({
          id: delivery.id,
          leaseOwner,
          errorCode: classified.errorCode,
          now: failedAt,
          retryAt: cleanupRetryAt(failedAt),
        });
        this.options.logger.warn(
          recorded
            ? "file delivery cleanup failed"
            : "file delivery cleanup lease lost",
          fields(
            "error",
            recorded ? classified.errorCode : "CLEANUP_LEASE_LOST",
          ),
        );
        failed += 1;
      }
    }
    return {
      attempted: deliveries.length,
      completed,
      failed,
    };
  }
}
