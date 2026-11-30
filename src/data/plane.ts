import {
  AppError,
  hmacToken,
  isScopeSubset,
  parseScopes,
  sha256Hex,
  verifyJwt,
  type Clock,
  type DataResourceDescriptor,
  type DataEnvelope,
  type KeyRing,
  type Logger,
  type NjuSessionAccess,
  type Principal,
} from "../core/api.js";
import type { Store } from "../persistence/api.js";
import type { DataRegistry } from "./registry.js";

const CACHE_TTL_MS = 30_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 120;

interface DataTokenClaims {
  userId: string;
  principal: Principal;
  managedMcpId: string;
  installationId: string;
  scopes: string[];
  expiresAt: Date;
}

interface RateWindow {
  startedAt: number;
  count: number;
}

export interface DataPlaneOptions {
  store: Store;
  registry: DataRegistry;
  sessions: NjuSessionAccess;
  keyRing: KeyRing;
  clock: Clock;
  logger: Logger;
  assertionIssuer: string;
}

export class DataPlane {
  private readonly rateWindows = new Map<string, RateWindow>();

  constructor(private readonly options: DataPlaneOptions) {}

  catalog(): DataResourceDescriptor[] {
    return this.options.registry.list(this.options.registry.scopes());
  }

  async discover(token: string): Promise<Record<string, unknown>> {
    const claims = this.verify(token);
    await this.recheck(claims);
    return {
      resources: this.options.registry
        .list(claims.scopes)
        .map((resource) => ({
          namespace: resource.namespace,
          resource: resource.resource,
          schema: resource.schema,
          version: resource.version,
          scope: resource.scope,
          params: resource.params,
        })),
    };
  }

  async read(input: {
    token: string;
    namespace: string;
    resource: string;
    params: Record<string, string>;
    requestId: string;
  }): Promise<DataEnvelope> {
    const startedAt = Date.now();
    let claims: DataTokenClaims | null = null;
    let descriptor: DataResourceDescriptor | null = null;
    try {
      claims = this.verify(input.token);
      const resolved = this.options.registry.resolve(
        input.namespace,
        input.resource,
      );
      const adapter = resolved.adapter;
      const resource = resolved.descriptor;
      descriptor = resource;
      if (!claims.scopes.includes(resource.scope)) {
        throw new AppError("SCOPE_REQUIRED", `需要 ${resource.scope}。`);
      }
      const undeclared = Object.keys(input.params).filter(
        (name) => !resource.params.includes(name),
      );
      if (undeclared.length > 0) {
        throw new AppError("INVALID_PARAMS", "请求包含未声明的参数。");
      }
      await this.recheck(claims);
      this.rateLimit(claims.principal, resource.namespace, resource.resource);

      const cacheKey = sha256Hex(
        JSON.stringify({
          user: claims.userId,
          principal: claims.principal,
          installation: claims.installationId,
          resource: `${resource.namespace}/${resource.resource}`,
          schema: resource.schema,
          version: resource.version,
          params: Object.fromEntries(
            Object.entries(input.params).sort(([left], [right]) =>
              left.localeCompare(right),
            ),
          ),
        }),
      );
      const cached = await this.options.store.getCache<unknown>(
        cacheKey,
        this.options.clock.now(),
      );
      if (cached) {
        await this.audit(claims, resource, startedAt, true, null, cached);
        return cached;
      }

      let data: unknown;
      try {
        data = await adapter.read({
          userId: claims.userId,
          resource: resource.resource,
          params: input.params,
        });
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw new AppError("UPSTREAM_UNAVAILABLE", "数据源不可用。", { cause: error });
      }
      const now = this.options.clock.now();
      const envelope: DataEnvelope = {
        schema: resource.schema,
        version: resource.version,
        resource: this.resourceUri(resource.namespace, resource.resource, input.params),
        retrievedAt: now.toISOString(),
        data,
      };
      await this.options.store.setCache({
        key: cacheKey,
        userId: claims.userId,
        principal: claims.principal,
        envelope,
        now,
        expiresAt: new Date(now.getTime() + CACHE_TTL_MS),
      });
      await this.audit(claims, resource, startedAt, true, null, envelope);
      return envelope;
    } catch (error) {
      await this.audit(
        claims,
        descriptor,
        startedAt,
        false,
        error instanceof AppError ? error.code : "INTERNAL",
        null,
      );
      throw error;
    }
  }

  verify(token: string): DataTokenClaims {
    let claims;
    try {
      claims = verifyJwt(token, {
        publicKey: this.options.keyRing.assertionPublicKey,
        expectedAlgorithm: "EdDSA",
        expectedKeyId: this.options.keyRing.assertionKeyId,
        audience: "nova-data",
        issuer: this.options.assertionIssuer,
        clock: () => this.options.clock.now(),
      });
    } catch {
      throw new AppError("AUTH_REQUIRED", "data token 无效或已过期。");
    }
    if (
      typeof claims.sub !== "string" ||
      typeof claims.principal_kind !== "string" ||
      (claims.principal_kind !== "agent" &&
        claims.principal_kind !== "oauth_client") ||
      typeof claims.principal_id !== "string" ||
      typeof claims.managed_mcp_id !== "string" ||
      typeof claims.installation_id !== "string" ||
      typeof claims.scope !== "string"
    ) {
      throw new AppError("AUTH_REQUIRED", "data token claims 不完整。");
    }
    let scopes: string[];
    try {
      scopes = parseScopes(claims.scope);
    } catch {
      throw new AppError("AUTH_REQUIRED", "data token scope 格式不正确。");
    }
    return {
      userId: claims.sub,
      principal: {
        kind: claims.principal_kind,
        id: claims.principal_id,
      },
      managedMcpId: claims.managed_mcp_id,
      installationId: claims.installation_id,
      scopes,
      expiresAt: new Date((claims.exp ?? 0) * 1000),
    };
  }

  private async recheck(claims: DataTokenClaims): Promise<void> {
    if (!(await this.options.sessions.hasActive(claims.userId))) {
      throw new AppError("ACCESS_DENIED", "南京大学会话已失效。");
    }
    const installation = await this.options.store.getInstallationById(
      claims.installationId,
    );
    if (
      !installation ||
      installation.revokedAt ||
      installation.userId !== claims.userId ||
      installation.principalKind !== claims.principal.kind ||
      installation.principalId !== claims.principal.id ||
      installation.managedMcpId !== claims.managedMcpId ||
      !isScopeSubset(claims.scopes, installation.scopes)
    ) {
      throw new AppError("ACCESS_DENIED", "MCP 安装已撤销或授权已变化。");
    }
    const mcp = await this.options.store.getManagedMcpById(claims.managedMcpId);
    if (
      !mcp ||
      mcp.status !== "published" ||
      !isScopeSubset(claims.scopes, mcp.allowedScopes)
    ) {
      throw new AppError("ACCESS_DENIED", "MCP 已停用。");
    }
  }

  private rateLimit(principal: Principal, namespace: string, resource: string): void {
    const now = this.options.clock.now().getTime();
    const key = hmacToken(this.options.keyRing.ipHmac, `${principal.kind}:${principal.id}:${namespace}/${resource}`);
    const existing = this.rateWindows.get(key);
    if (this.rateWindows.size > 10_000) {
      for (const [entryKey, entry] of this.rateWindows) {
        if (now - entry.startedAt >= RATE_LIMIT_WINDOW_MS) {
          this.rateWindows.delete(entryKey);
        }
      }
    }
    if (!existing || now - existing.startedAt >= RATE_LIMIT_WINDOW_MS) {
      this.rateWindows.set(key, { startedAt: now, count: 1 });
      return;
    }
    existing.count += 1;
    if (existing.count > RATE_LIMIT_MAX) {
      throw new AppError("RATE_LIMITED", "请求过于频繁。");
    }
  }

  private resourceUri(
    namespace: string,
    resource: string,
    params: Record<string, string>,
  ): string {
    const query = new URLSearchParams(
      Object.entries(params).sort(([left], [right]) => left.localeCompare(right)),
    ).toString();
    return `nju://${namespace}/${resource}${query ? `?${query}` : ""}`;
  }

  private async audit(
    claims: DataTokenClaims | null,
    descriptor: { namespace: string; resource: string } | null,
    startedAt: number,
    ok: boolean,
    errorCode: string | null,
    envelope: DataEnvelope | null,
  ): Promise<void> {
    try {
      await this.options.store.recordAudit({
        userId: claims?.userId ?? null,
        principal: claims?.principal ?? null,
        event: "nju_data_read",
        managedMcpId: claims?.managedMcpId ?? null,
        namespace: descriptor?.namespace ?? null,
        resource: descriptor?.resource ?? null,
        status: ok ? "ok" : "error",
        durationMs: Date.now() - startedAt,
        sizeBytes: envelope ? Buffer.byteLength(JSON.stringify(envelope.data)) : null,
        errorCode,
        createdAt: this.options.clock.now(),
      });
    } catch (error) {
      this.options.logger.warn("data audit write failed", { error });
    }
  }
}
