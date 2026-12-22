import {
  AppError,
  decryptSecret,
  encryptSecret,
  type BoxConnectionState,
  type Clock,
  type KeyRing,
  type Logger,
} from "../core/api.js";
import type { Store } from "../persistence/api.js";
import {
  BoxClientError,
  type BoxClient,
  type BoxRepoApiToken,
  type BoxRepository,
} from "./box.js";

const RELAY_REPOSITORY_NAME = "nova-file-relay";
const NOVA_APP_NAME = "nova";
const BOX_CONNECTION_AAD_PREFIX = "nova-box-connection-v1";

class BoxProvisioningError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "BoxProvisioningError";
  }
}

export interface BoxCredentials {
  repoId: string;
  token: string;
}

export interface BoxConnectionAccess {
  getAccess(userId: string): Promise<BoxCredentials>;
  markRejected(userId: string, errorCode: string): Promise<void>;
}

export interface BoxConnectionProvisioner {
  provision(
    userId: string,
    username: string,
    password: string,
  ): Promise<void>;
  remove(userId: string): Promise<void>;
  state(userId: string): Promise<BoxConnectionState>;
}

export interface BoxConnectionServiceOptions {
  store: Store;
  keyRing: KeyRing;
  clock: Clock;
  logger: Logger;
  box: BoxClient;
}

export function boxConnectionAad(userId: string, repoId: string): string {
  return JSON.stringify([BOX_CONNECTION_AAD_PREFIX, userId, repoId]);
}

function safeErrorCode(value: string): string {
  return /^[A-Z0-9_]{1,64}$/.test(value) ? value : "BOX_INVALID";
}

function provisioningFailureCode(error: unknown): string {
  if (error instanceof BoxProvisioningError) {
    return safeErrorCode(error.code);
  }
  if (error instanceof BoxClientError) {
    if (error.kind === "unauthorized" || error.kind === "forbidden") {
      return "BOX_AUTH_FAILED";
    }
    if (error.kind === "rate_limited") return "BOX_RATE_LIMITED";
    if (error.kind === "invalid") return "BOX_INVALID_RESPONSE";
    return "BOX_UNAVAILABLE";
  }
  return "BOX_INTERNAL";
}

function relayRepositoryOf(
  repositories: readonly BoxRepository[],
): BoxRepository | null {
  return (
    repositories
      .filter((repository) => repository.repoName === RELAY_REPOSITORY_NAME)
      .sort((left, right) => left.repoId.localeCompare(right.repoId))[0] ??
    null
  );
}

function novaTokenOf(
  tokens: readonly BoxRepoApiToken[],
  repoId: string,
): BoxRepoApiToken | null {
  const novaTokens = tokens.filter((token) => token.appName === NOVA_APP_NAME);
  for (const token of novaTokens) {
    if (token.repoId && token.repoId !== repoId) {
      throw new BoxProvisioningError("BOX_INVALID_RESPONSE");
    }
  }
  return (
    novaTokens.find(
      (token) => token.permission === "rw" && token.token.length > 0,
    ) ?? null
  );
}

function boxNotConnected(): AppError {
  return new AppError(
    "BOX_NOT_CONNECTED",
    "Box 文件交付尚未开通或授权已失效，请重新登录 Nova。",
  );
}

export class BoxConnectionService
  implements BoxConnectionProvisioner, BoxConnectionAccess
{
  constructor(private readonly options: BoxConnectionServiceOptions) {}

  async provision(
    userId: string,
    username: string,
    password: string,
  ): Promise<void> {
    try {
      const accountToken = await this.options.box.authenticate(
        username,
        password,
      );
      const repository = await this.findOrCreateRelayRepository(accountToken);
      const repoToken = await this.findOrCreateRelayToken(
        accountToken,
        repository.repoId,
      );
      const tokenEnvelope = encryptSecret(
        this.options.keyRing.boxToken,
        repoToken.token,
        boxConnectionAad(userId, repository.repoId),
      );
      await this.options.store.saveBoxConnection({
        userId,
        repoId: repository.repoId,
        tokenEnvelope,
        now: this.options.clock.now(),
      });
      this.options.logger.info("box connection ready", {
        userId,
        status: "connected",
      });
    } catch (error) {
      const errorCode = provisioningFailureCode(error);
      this.options.logger.warn("box provisioning failed", {
        userId,
        errorCode,
      });
      try {
        await this.options.store.recordBoxConnectionAttemptFailure({
          userId,
          errorCode,
          now: this.options.clock.now(),
        });
      } catch {
        this.options.logger.error("box connection state update failed", {
          userId,
          errorCode,
        });
      }
    }
  }

  async remove(userId: string): Promise<void> {
    await this.options.store.deleteBoxConnection(userId);
  }

  async state(userId: string): Promise<BoxConnectionState> {
    const connection = await this.options.store.getBoxConnection(userId);
    return connection?.status ?? "disconnected";
  }

  async getAccess(userId: string): Promise<BoxCredentials> {
    const connection = await this.options.store.getBoxConnection(userId);
    if (
      !connection ||
      connection.status !== "connected" ||
      !connection.repoId ||
      !connection.tokenEnvelope
    ) {
      throw boxNotConnected();
    }
    try {
      const token = decryptSecret(
        this.options.keyRing.boxToken,
        connection.tokenEnvelope,
        boxConnectionAad(userId, connection.repoId),
      );
      if (!token) throw new Error("empty box token");
      return { repoId: connection.repoId, token };
    } catch {
      await this.markRejected(userId, "BOX_TOKEN_UNREADABLE");
      throw boxNotConnected();
    }
  }

  async markRejected(userId: string, errorCode: string): Promise<void> {
    const safeCode = safeErrorCode(errorCode);
    try {
      await this.options.store.recordBoxConnectionFailure({
        userId,
        errorCode: safeCode,
        now: this.options.clock.now(),
      });
    } catch {
      this.options.logger.error("box connection state update failed", {
        userId,
        errorCode: safeCode,
      });
    }
  }

  private async findOrCreateRelayRepository(
    accountToken: string,
  ): Promise<BoxRepository> {
    const existing = relayRepositoryOf(
      await this.options.box.listRepositories(accountToken),
    );
    if (existing) return existing;

    try {
      const created = await this.options.box.createRepository(
        accountToken,
        RELAY_REPOSITORY_NAME,
      );
      if (created.repoName !== RELAY_REPOSITORY_NAME) {
        throw new BoxProvisioningError("BOX_INVALID_RESPONSE");
      }
      return created;
    } catch (error) {
      if (
        error instanceof BoxClientError &&
        (error.kind === "conflict" || error.kind === "rejected")
      ) {
        const raced = relayRepositoryOf(
          await this.options.box.listRepositories(accountToken),
        );
        if (raced) return raced;
      }
      throw error;
    }
  }

  private async findOrCreateRelayToken(
    accountToken: string,
    repoId: string,
  ): Promise<BoxRepoApiToken> {
    const existingTokens = await this.options.box.listRepoApiTokens(
      accountToken,
      repoId,
    );
    const existing = novaTokenOf(existingTokens, repoId);
    if (existing) return existing;
    if (existingTokens.some((token) => token.appName === NOVA_APP_NAME)) {
      throw new BoxProvisioningError("BOX_TOKEN_PERMISSION_INVALID");
    }

    try {
      const created = await this.options.box.createRepoApiToken(
        accountToken,
        repoId,
        NOVA_APP_NAME,
        "rw",
      );
      if (
        created.appName !== NOVA_APP_NAME ||
        (created.repoId && created.repoId !== repoId)
      ) {
        throw new BoxProvisioningError("BOX_INVALID_RESPONSE");
      }
      if (created.permission !== "rw") {
        throw new BoxProvisioningError("BOX_TOKEN_PERMISSION_INVALID");
      }
      return created;
    } catch (error) {
      if (
        error instanceof BoxClientError &&
        (error.kind === "conflict" || error.kind === "rejected")
      ) {
        const racedTokens = await this.options.box.listRepoApiTokens(
          accountToken,
          repoId,
        );
        const raced = novaTokenOf(racedTokens, repoId);
        if (raced) return raced;
        if (racedTokens.some((token) => token.appName === NOVA_APP_NAME)) {
          throw new BoxProvisioningError("BOX_TOKEN_PERMISSION_INVALID");
        }
      }
      throw error;
    }
  }
}
