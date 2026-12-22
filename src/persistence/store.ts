import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";
import {
  AppError,
  randomId,
  type Agent,
  type AgentSession,
  type BoxConnection,
  type DataEnvelope,
  type FileDelivery,
  type ManagedMcp,
  type ManagedMcpInstallation,
  type ManagedMcpSession,
  type NjuIdentity,
  type OAuthAuthorizationCode,
  type OAuthClient,
  type OAuthClientGrantView,
  type OAuthClientLabel,
  type OAuthTokenRecord,
  type Principal,
  type StoredNjuSession,
  type User,
} from "../core/api.js";
import type { LoginState, Store, UserInstallation } from "./storeTypes.js";

type Db = Pool | PoolClient;

interface UserRow extends QueryResultRow {
  id: string;
  nju_sub: string;
  identity: unknown;
  created_at: Date;
  updated_at: Date;
}

interface NjuSessionRow extends QueryResultRow {
  id: string;
  user_id: string;
  castgc_envelope: string;
  status: "active" | "superseded" | "expired";
  auth_time: Date;
  last_checked_at: Date;
  created_at: Date;
}

interface AgentRow extends QueryResultRow {
  id: string;
  user_id: string;
  client_name: string;
  created_at: Date;
}

interface BoxConnectionRow extends QueryResultRow {
  user_id: string;
  status: "connected" | "failed";
  repo_id: string | null;
  token_envelope: string | null;
  connected_at: Date | null;
  last_attempt_at: Date;
  last_error_code: string | null;
  updated_at: Date;
}

interface AgentSessionRow extends QueryResultRow {
  id: string;
  token_hash: string;
  user_id: string | null;
  agent_id: string | null;
  client_name: string;
  created_at: Date;
  last_seen_at: Date | null;
  expires_at: Date;
  revoked_at: Date | null;
}

interface LoginStateRow extends QueryResultRow {
  id: string;
  state_hash: string;
  purpose: string;
  return_to: string | null;
  user_id: string | null;
  agent_session_id: string | null;
  created_at: Date;
  expires_at: Date;
  consumed_at: Date | null;
}

interface OAuthClientRow extends QueryResultRow {
  client_id: string;
  client_secret_hash: string | null;
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  token_endpoint_auth_method: OAuthClient["tokenEndpointAuthMethod"];
  created_at: Date;
  updated_at: Date;
}

interface OAuthClientLabelRow extends QueryResultRow {
  user_id: string;
  client_id: string;
  device_label: string;
  created_at: Date;
  updated_at: Date;
}

interface OAuthClientGrantRow extends QueryResultRow {
  client_id: string;
  client_name: string;
  device_label: string;
}

interface AuthorizationCodeRow extends QueryResultRow {
  code_hash: string;
  client_id: string;
  user_id: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: "S256";
  scope: string[];
  expires_at: Date;
  consumed_at: Date | null;
  created_at: Date;
}

interface OAuthTokenRow extends QueryResultRow {
  id: string;
  token_hash: string;
  kind: "access" | "refresh";
  client_id: string;
  user_id: string;
  scope: string[];
  family_id: string;
  expires_at: Date;
  revoked_at: Date | null;
  replaced_by: string | null;
  created_at: Date;
}

interface ManagedMcpRow extends QueryResultRow {
  id: string;
  slug: string;
  name: string;
  audience: string;
  upstream_url: string;
  description: string;
  allowed_scopes: string[];
  required_attributes: unknown;
  status: "published" | "disabled";
  created_at: Date;
  updated_at: Date;
}

interface InstallationRow extends QueryResultRow {
  id: string;
  user_id: string;
  principal_kind: "agent" | "oauth_client";
  principal_id: string;
  managed_mcp_id: string;
  scopes: string[];
  created_at: Date;
  revoked_at: Date | null;
}

interface ManagedSessionRow extends QueryResultRow {
  session_hash: string;
  managed_mcp_id: string;
  installation_id: string;
  user_id: string;
  principal_kind: "agent" | "oauth_client";
  principal_id: string;
  upstream_session_envelope: string;
  created_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
}

interface FileDeliveryRow extends QueryResultRow {
  id: string;
  user_id: string;
  principal_kind: "agent" | "oauth_client";
  principal_id: string;
  managed_mcp_id: string;
  installation_id: string;
  filename: string;
  box_path: string;
  created_at: Date;
  expires_at: Date;
  cleanup_status: "active" | "pending" | "done";
  cleanup_attempts: number;
  cleanup_error_code: string | null;
  deleted_at: Date | null;
  updated_at: Date;
}

function identityOf(value: unknown): NjuIdentity {
  if (!value || typeof value !== "object") return {};
  const output: NjuIdentity = {};
  for (const [key, entry] of Object.entries(value)) {
    if (Array.isArray(entry)) {
      output[key] = entry.filter((item): item is string => typeof item === "string");
    } else if (typeof entry === "string") {
      output[key] = [entry];
    }
  }
  return output;
}

function userOf(row: UserRow): User {
  return {
    id: row.id,
    njuSub: row.nju_sub,
    identity: identityOf(row.identity),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function sessionOf(row: NjuSessionRow): StoredNjuSession {
  return {
    id: row.id,
    userId: row.user_id,
    castgcEnvelope: row.castgc_envelope,
    status: row.status,
    authTime: row.auth_time,
    lastCheckedAt: row.last_checked_at,
    createdAt: row.created_at,
  };
}

function agentOf(row: AgentRow): Agent {
  return {
    id: row.id,
    userId: row.user_id,
    clientName: row.client_name,
    createdAt: row.created_at,
  };
}

function boxConnectionOf(row: BoxConnectionRow): BoxConnection {
  return {
    userId: row.user_id,
    status: row.status,
    repoId: row.repo_id,
    tokenEnvelope: row.token_envelope,
    connectedAt: row.connected_at,
    lastAttemptAt: row.last_attempt_at,
    lastErrorCode: row.last_error_code,
    updatedAt: row.updated_at,
  };
}

function agentSessionOf(row: AgentSessionRow): AgentSession {
  return {
    id: row.id,
    tokenHash: row.token_hash,
    userId: row.user_id,
    agentId: row.agent_id,
    clientName: row.client_name,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
  };
}

function loginStateOf(row: LoginStateRow): LoginState {
  return {
    id: row.id,
    stateHash: row.state_hash,
    purpose: row.purpose,
    returnTo: row.return_to,
    userId: row.user_id,
    agentSessionId: row.agent_session_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    consumedAt: row.consumed_at,
  };
}

function oauthClientOf(row: OAuthClientRow): OAuthClient {
  return {
    clientId: row.client_id,
    clientSecretHash: row.client_secret_hash,
    clientName: row.client_name,
    redirectUris: row.redirect_uris,
    grantTypes: row.grant_types,
    tokenEndpointAuthMethod: row.token_endpoint_auth_method,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function oauthClientLabelOf(row: OAuthClientLabelRow): OAuthClientLabel {
  return {
    userId: row.user_id,
    clientId: row.client_id,
    deviceLabel: row.device_label,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function authorizationCodeOf(row: AuthorizationCodeRow): OAuthAuthorizationCode {
  return {
    codeHash: row.code_hash,
    clientId: row.client_id,
    userId: row.user_id,
    redirectUri: row.redirect_uri,
    codeChallenge: row.code_challenge,
    codeChallengeMethod: row.code_challenge_method,
    scope: row.scope,
    expiresAt: row.expires_at,
    consumedAt: row.consumed_at,
    createdAt: row.created_at,
  };
}

function oauthTokenOf(row: OAuthTokenRow): OAuthTokenRecord {
  return {
    id: row.id,
    tokenHash: row.token_hash,
    kind: row.kind,
    clientId: row.client_id,
    userId: row.user_id,
    scope: row.scope,
    familyId: row.family_id,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    replacedBy: row.replaced_by,
    createdAt: row.created_at,
  };
}

function managedMcpOf(row: ManagedMcpRow): ManagedMcp {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    audience: row.audience,
    upstreamUrl: row.upstream_url,
    description: row.description,
    allowedScopes: row.allowed_scopes,
    requiredAttributes: identityOf(row.required_attributes),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function installationOf(row: InstallationRow): ManagedMcpInstallation {
  return {
    id: row.id,
    userId: row.user_id,
    principalKind: row.principal_kind,
    principalId: row.principal_id,
    managedMcpId: row.managed_mcp_id,
    scopes: row.scopes,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  };
}

function managedSessionOf(row: ManagedSessionRow): ManagedMcpSession {
  return {
    sessionHash: row.session_hash,
    managedMcpId: row.managed_mcp_id,
    installationId: row.installation_id,
    userId: row.user_id,
    principalKind: row.principal_kind,
    principalId: row.principal_id,
    upstreamSessionEnvelope: row.upstream_session_envelope,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
  };
}

function fileDeliveryOf(row: FileDeliveryRow): FileDelivery {
  return {
    id: row.id,
    userId: row.user_id,
    principal: {
      kind: row.principal_kind,
      id: row.principal_id,
    },
    managedMcpId: row.managed_mcp_id,
    installationId: row.installation_id,
    filename: row.filename,
    boxPath: row.box_path,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    cleanupStatus: row.cleanup_status,
    cleanupAttempts: row.cleanup_attempts,
    cleanupErrorCode: row.cleanup_error_code,
    deletedAt: row.deleted_at,
    updatedAt: row.updated_at,
  };
}

export class PostgresStore implements Store {
  constructor(
    private readonly db: Db,
    private readonly pool: Pool | null = null,
  ) {}

  private async query<Row extends QueryResultRow = QueryResultRow>(
    sql: string,
    values: unknown[] = [],
  ): Promise<QueryResult<Row>> {
    return this.db.query<Row>(sql, values);
  }

  close(): Promise<void> {
    return this.pool ? this.pool.end() : Promise.resolve();
  }

  async withTransaction<T>(run: (store: Store) => Promise<T>): Promise<T> {
    if (!this.pool) throw new Error("nested transactions are not supported");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await run(new PostgresStore(client));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private async maybeTransaction<T>(
    run: (store: Store) => Promise<T>,
  ): Promise<T> {
    return this.pool ? this.withTransaction(run) : run(this);
  }

  async findOrCreateUser(input: {
    njuSub: string;
    identity: NjuIdentity;
    now: Date;
  }): Promise<User> {
    const result = await this.query<UserRow>(
      `INSERT INTO nova.users (id, nju_sub, identity, created_at, updated_at)
       VALUES ($1, $2, $3::jsonb, $4, $4)
       ON CONFLICT (nju_sub) DO UPDATE
         SET identity = EXCLUDED.identity, updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [randomId(), input.njuSub, JSON.stringify(input.identity), input.now],
    );
    return userOf(result.rows[0]!);
  }

  async findUserById(id: string): Promise<User | null> {
    const result = await this.query<UserRow>(
      "SELECT * FROM nova.users WHERE id = $1",
      [id],
    );
    return result.rows[0] ? userOf(result.rows[0]) : null;
  }

  async activateNjuSession(input: {
    sessionId: string;
    userId: string;
    castgcEnvelope: string;
    authTime: Date;
    now: Date;
  }): Promise<StoredNjuSession> {
    return this.maybeTransaction(async (store) => {
      const tx = store as PostgresStore;
      await tx.query("SELECT id FROM nova.users WHERE id = $1 FOR UPDATE", [
        input.userId,
      ]);
      await tx.query(
        `UPDATE nova.nju_sessions
         SET status = 'superseded', updated_at = $2
         WHERE user_id = $1 AND status = 'active'`,
        [input.userId, input.now],
      );
      const result = await tx.query<NjuSessionRow>(
        `INSERT INTO nova.nju_sessions
           (id, user_id, castgc_envelope, status, auth_time, last_checked_at,
            created_at, updated_at)
         VALUES ($1, $2, $3, 'active', $4, $5, $5, $5)
         RETURNING *`,
        [input.sessionId, input.userId, input.castgcEnvelope, input.authTime, input.now],
      );
      return sessionOf(result.rows[0]!);
    });
  }

  async getActiveNjuSession(userId: string): Promise<StoredNjuSession | null> {
    const result = await this.query<NjuSessionRow>(
      "SELECT * FROM nova.nju_sessions WHERE user_id = $1 AND status = 'active'",
      [userId],
    );
    return result.rows[0] ? sessionOf(result.rows[0]) : null;
  }

  async requireActiveNjuSession(userId: string): Promise<StoredNjuSession> {
    const session = await this.getActiveNjuSession(userId);
    if (!session) {
      throw new AppError("NO_ACTIVE_SESSION", "需要有效的南京大学会话。");
    }
    return session;
  }

  async getNjuSessionById(id: string): Promise<StoredNjuSession | null> {
    const result = await this.query<NjuSessionRow>(
      "SELECT * FROM nova.nju_sessions WHERE id = $1",
      [id],
    );
    return result.rows[0] ? sessionOf(result.rows[0]) : null;
  }

  async touchNjuSession(id: string, now: Date): Promise<void> {
    await this.query(
      `UPDATE nova.nju_sessions
       SET last_checked_at = $2, updated_at = $2,
           lease_owner = NULL, lease_until = NULL
       WHERE id = $1`,
      [id, now],
    );
  }

  async expireNjuSession(id: string, now: Date): Promise<void> {
    await this.query(
      `UPDATE nova.nju_sessions
       SET status = 'expired', updated_at = $2,
           lease_owner = NULL, lease_until = NULL
       WHERE id = $1 AND status = 'active'`,
      [id, now],
    );
  }

  async revokeNjuSessions(userId: string, now: Date): Promise<void> {
    await this.query(
      `UPDATE nova.nju_sessions
       SET status = 'expired', updated_at = $2
       WHERE user_id = $1 AND status = 'active'`,
      [userId, now],
    );
  }

  async leaseKeepaliveSessions(input: {
    now: Date;
    dueBefore: Date;
    leaseOwner: string;
    leaseMs: number;
    limit: number;
  }): Promise<StoredNjuSession[]> {
    const leaseUntil = new Date(input.now.getTime() + input.leaseMs);
    const result = await this.query<NjuSessionRow>(
      `WITH due AS (
         SELECT id FROM nova.nju_sessions
         WHERE status = 'active'
           AND last_checked_at <= $1
           AND (lease_until IS NULL OR lease_until < $2)
         ORDER BY last_checked_at
         LIMIT $3
         FOR UPDATE SKIP LOCKED
       )
       UPDATE nova.nju_sessions s
       SET lease_owner = $4, lease_until = $5
       FROM due
       WHERE s.id = due.id
       RETURNING s.*`,
      [input.dueBefore, input.now, input.limit, input.leaseOwner, leaseUntil],
    );
    return result.rows.map(sessionOf);
  }

  async releaseKeepaliveSession(id: string, leaseOwner: string): Promise<void> {
    await this.query(
      `UPDATE nova.nju_sessions
       SET lease_owner = NULL, lease_until = NULL
       WHERE id = $1 AND lease_owner = $2`,
      [id, leaseOwner],
    );
  }

  async createLoginState(input: {
    stateHash: string;
    purpose: string;
    returnTo: string | null;
    userId: string | null;
    agentSessionId: string | null;
    expiresAt: Date;
    now: Date;
  }): Promise<LoginState> {
    const result = await this.query<LoginStateRow>(
      `INSERT INTO nova.login_states
         (id, state_hash, purpose, return_to, user_id, agent_session_id,
          created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        randomId(),
        input.stateHash,
        input.purpose,
        input.returnTo,
        input.userId,
        input.agentSessionId,
        input.now,
        input.expiresAt,
      ],
    );
    return loginStateOf(result.rows[0]!);
  }

  async consumeLoginState(input: {
    stateHash: string;
    purpose: string;
    now: Date;
  }): Promise<LoginState | null> {
    const result = await this.query<LoginStateRow>(
      `UPDATE nova.login_states
       SET consumed_at = $3
       WHERE state_hash = $1 AND purpose = $2
         AND consumed_at IS NULL AND expires_at > $3
       RETURNING *`,
      [input.stateHash, input.purpose, input.now],
    );
    return result.rows[0] ? loginStateOf(result.rows[0]) : null;
  }

  async deleteExpiredLoginStates(now: Date): Promise<void> {
    await this.query("DELETE FROM nova.login_states WHERE expires_at < $1", [now]);
  }

  async getBoxConnection(userId: string): Promise<BoxConnection | null> {
    const result = await this.query<BoxConnectionRow>(
      "SELECT * FROM nova.box_connections WHERE user_id = $1",
      [userId],
    );
    return result.rows[0] ? boxConnectionOf(result.rows[0]) : null;
  }

  async saveBoxConnection(input: {
    userId: string;
    repoId: string;
    tokenEnvelope: string;
    now: Date;
  }): Promise<BoxConnection> {
    const result = await this.query<BoxConnectionRow>(
      `INSERT INTO nova.box_connections
         (user_id, status, repo_id, token_envelope, connected_at,
          last_attempt_at, last_error_code, updated_at)
       VALUES ($1, 'connected', $2, $3, $4, $4, NULL, $4)
       ON CONFLICT (user_id) DO UPDATE
         SET status = 'connected',
             repo_id = EXCLUDED.repo_id,
             token_envelope = EXCLUDED.token_envelope,
             connected_at = EXCLUDED.connected_at,
             last_attempt_at = EXCLUDED.last_attempt_at,
             last_error_code = NULL,
             updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [input.userId, input.repoId, input.tokenEnvelope, input.now],
    );
    return boxConnectionOf(result.rows[0]!);
  }

  async recordBoxConnectionFailure(input: {
    userId: string;
    errorCode: string;
    now: Date;
  }): Promise<BoxConnection> {
    const result = await this.query<BoxConnectionRow>(
      `INSERT INTO nova.box_connections
         (user_id, status, repo_id, token_envelope, connected_at,
          last_attempt_at, last_error_code, updated_at)
       VALUES ($1, 'failed', NULL, NULL, NULL, $3, $2, $3)
       ON CONFLICT (user_id) DO UPDATE
         SET status = 'failed',
             repo_id = NULL,
             token_envelope = NULL,
             connected_at = NULL,
             last_attempt_at = EXCLUDED.last_attempt_at,
             last_error_code = EXCLUDED.last_error_code,
             updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [input.userId, input.errorCode, input.now],
    );
    return boxConnectionOf(result.rows[0]!);
  }

  async recordBoxConnectionAttemptFailure(input: {
    userId: string;
    errorCode: string;
    now: Date;
  }): Promise<BoxConnection | null> {
    const result = await this.query<BoxConnectionRow>(
      `INSERT INTO nova.box_connections
         (user_id, status, repo_id, token_envelope, connected_at,
          last_attempt_at, last_error_code, updated_at)
       VALUES ($1, 'failed', NULL, NULL, NULL, $3, $2, $3)
       ON CONFLICT (user_id) DO UPDATE
         SET status = 'failed',
             repo_id = NULL,
             token_envelope = NULL,
             connected_at = NULL,
             last_attempt_at = EXCLUDED.last_attempt_at,
             last_error_code = EXCLUDED.last_error_code,
             updated_at = EXCLUDED.updated_at
         WHERE nova.box_connections.status = 'failed'
       RETURNING *`,
      [input.userId, input.errorCode, input.now],
    );
    return result.rows[0] ? boxConnectionOf(result.rows[0]) : null;
  }

  async deleteBoxConnection(userId: string): Promise<void> {
    await this.query("DELETE FROM nova.box_connections WHERE user_id = $1", [
      userId,
    ]);
  }

  async findOrCreateAgent(input: {
    userId: string;
    clientName: string;
    now: Date;
  }): Promise<Agent> {
    const clientName = input.clientName.trim().toLowerCase() || "unknown-agent";
    const result = await this.query<AgentRow>(
      `INSERT INTO nova.agents (id, user_id, client_name, created_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, client_name) DO UPDATE
         SET client_name = EXCLUDED.client_name
       RETURNING *`,
      [randomId(), input.userId, clientName, input.now],
    );
    return agentOf(result.rows[0]!);
  }

  async findAgentById(id: string): Promise<Agent | null> {
    const result = await this.query<AgentRow>(
      "SELECT * FROM nova.agents WHERE id = $1",
      [id],
    );
    return result.rows[0] ? agentOf(result.rows[0]) : null;
  }

  async listAgentsForUser(userId: string): Promise<Agent[]> {
    const result = await this.query<AgentRow>(
      "SELECT * FROM nova.agents WHERE user_id = $1 ORDER BY created_at",
      [userId],
    );
    return result.rows.map(agentOf);
  }

  async createAgentSession(input: {
    tokenHash: string;
    clientName: string;
    expiresAt: Date;
    now: Date;
  }): Promise<AgentSession> {
    const result = await this.query<AgentSessionRow>(
      `INSERT INTO nova.agent_sessions
         (id, token_hash, client_name, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [randomId(), input.tokenHash, input.clientName, input.now, input.expiresAt],
    );
    return agentSessionOf(result.rows[0]!);
  }

  async getAgentSessionByHash(tokenHash: string): Promise<AgentSession | null> {
    const result = await this.query<AgentSessionRow>(
      "SELECT * FROM nova.agent_sessions WHERE token_hash = $1",
      [tokenHash],
    );
    return result.rows[0] ? agentSessionOf(result.rows[0]) : null;
  }

  async getAgentSessionById(id: string): Promise<AgentSession | null> {
    const result = await this.query<AgentSessionRow>(
      "SELECT * FROM nova.agent_sessions WHERE id = $1",
      [id],
    );
    return result.rows[0] ? agentSessionOf(result.rows[0]) : null;
  }

  async bindAgentSession(input: {
    id: string;
    userId: string;
    agentId: string;
    now: Date;
    expiresAt: Date;
  }): Promise<AgentSession | null> {
    const result = await this.query<AgentSessionRow>(
      `UPDATE nova.agent_sessions
       SET user_id = $2, agent_id = $3, last_seen_at = $4, expires_at = $5
       WHERE id = $1 AND revoked_at IS NULL AND expires_at > $4
         AND (user_id IS NULL OR user_id = $2)
         AND (agent_id IS NULL OR agent_id = $3)
       RETURNING *`,
      [input.id, input.userId, input.agentId, input.now, input.expiresAt],
    );
    return result.rows[0] ? agentSessionOf(result.rows[0]) : null;
  }

  async touchAgentSession(id: string, now: Date): Promise<void> {
    await this.query(
      "UPDATE nova.agent_sessions SET last_seen_at = $2 WHERE id = $1",
      [id, now],
    );
  }

  async revokeAgentSession(id: string, now: Date): Promise<void> {
    await this.query(
      "UPDATE nova.agent_sessions SET revoked_at = $2 WHERE id = $1",
      [id, now],
    );
  }

  async revokeAgentSessionsForUser(userId: string, now: Date): Promise<void> {
    await this.query(
      `UPDATE nova.agent_sessions SET revoked_at = $2
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId, now],
    );
  }

  async createOAuthClient(input: {
    clientId: string;
    clientSecretHash: string | null;
    clientName: string;
    redirectUris: string[];
    grantTypes: string[];
    tokenEndpointAuthMethod: OAuthClient["tokenEndpointAuthMethod"];
    now: Date;
  }): Promise<OAuthClient> {
    const result = await this.query<OAuthClientRow>(
      `INSERT INTO nova.oauth_clients
         (client_id, client_secret_hash, client_name, redirect_uris, grant_types,
          token_endpoint_auth_method, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
       RETURNING *`,
      [
        input.clientId,
        input.clientSecretHash,
        input.clientName,
        input.redirectUris,
        input.grantTypes,
        input.tokenEndpointAuthMethod,
        input.now,
      ],
    );
    return oauthClientOf(result.rows[0]!);
  }

  async getOAuthClient(clientId: string): Promise<OAuthClient | null> {
    const result = await this.query<OAuthClientRow>(
      "SELECT * FROM nova.oauth_clients WHERE client_id = $1",
      [clientId],
    );
    return result.rows[0] ? oauthClientOf(result.rows[0]) : null;
  }

  async listOAuthClientGrantsForUser(
    userId: string,
  ): Promise<OAuthClientGrantView[]> {
    const result = await this.query<OAuthClientGrantRow>(
      `SELECT DISTINCT c.client_id, c.client_name, c.created_at,
              COALESCE(l.device_label, c.client_name) AS device_label
       FROM nova.oauth_clients c
       JOIN nova.oauth_tokens t ON t.client_id = c.client_id
       LEFT JOIN nova.oauth_client_labels l
         ON l.user_id = $1 AND l.client_id = c.client_id
       WHERE t.user_id = $1 AND t.revoked_at IS NULL AND t.expires_at > now()
       ORDER BY c.created_at`,
      [userId],
    );
    return result.rows.map((row) => ({
      clientId: row.client_id,
      clientName: row.client_name,
      deviceLabel: row.device_label,
    }));
  }

  async userHasOAuthClient(userId: string, clientId: string): Promise<boolean> {
    const result = await this.query(
      `SELECT 1 FROM nova.oauth_tokens
       WHERE user_id = $1 AND client_id = $2
         AND revoked_at IS NULL AND expires_at > now()
       LIMIT 1`,
      [userId, clientId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async upsertOAuthClientLabel(input: {
    userId: string;
    clientId: string;
    deviceLabel: string;
    now: Date;
  }): Promise<OAuthClientLabel> {
    const result = await this.query<OAuthClientLabelRow>(
      `INSERT INTO nova.oauth_client_labels
         (user_id, client_id, device_label, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $4)
       ON CONFLICT (user_id, client_id) DO UPDATE
         SET device_label = EXCLUDED.device_label,
             updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [input.userId, input.clientId, input.deviceLabel, input.now],
    );
    return oauthClientLabelOf(result.rows[0]!);
  }

  async deleteOAuthClientLabel(userId: string, clientId: string): Promise<void> {
    await this.query(
      "DELETE FROM nova.oauth_client_labels WHERE user_id = $1 AND client_id = $2",
      [userId, clientId],
    );
  }

  async deleteOAuthClientLabelsForUser(userId: string): Promise<void> {
    await this.query("DELETE FROM nova.oauth_client_labels WHERE user_id = $1", [
      userId,
    ]);
  }

  async listOAuthGrantScopes(
    userId: string,
    clientId: string,
    now: Date,
  ): Promise<string[]> {
    const result = await this.query<{ scope: string }>(
      `SELECT DISTINCT granted.scope
       FROM nova.oauth_tokens t
       CROSS JOIN LATERAL unnest(t.scope) AS granted(scope)
       WHERE t.user_id = $1 AND t.client_id = $2
         AND t.revoked_at IS NULL AND t.expires_at > $3
       ORDER BY granted.scope`,
      [userId, clientId, now],
    );
    return result.rows.map((row) => row.scope);
  }

  async createAuthorizationCode(input: {
    codeHash: string;
    clientId: string;
    userId: string;
    redirectUri: string;
    codeChallenge: string;
    codeChallengeMethod: "S256";
    scope: string[];
    expiresAt: Date;
    now: Date;
  }): Promise<OAuthAuthorizationCode> {
    const result = await this.query<AuthorizationCodeRow>(
      `INSERT INTO nova.oauth_authorization_codes
         (code_hash, client_id, user_id, redirect_uri, code_challenge,
          code_challenge_method, scope, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        input.codeHash,
        input.clientId,
        input.userId,
        input.redirectUri,
        input.codeChallenge,
        input.codeChallengeMethod,
        input.scope,
        input.expiresAt,
        input.now,
      ],
    );
    return authorizationCodeOf(result.rows[0]!);
  }

  async consumeAuthorizationCode(input: {
    codeHash: string;
    clientId: string;
    redirectUri: string;
    now: Date;
  }): Promise<OAuthAuthorizationCode | null> {
    const result = await this.query<AuthorizationCodeRow>(
      `UPDATE nova.oauth_authorization_codes
       SET consumed_at = $4
       WHERE code_hash = $1 AND client_id = $2 AND redirect_uri = $3
         AND consumed_at IS NULL AND expires_at > $4
       RETURNING *`,
      [input.codeHash, input.clientId, input.redirectUri, input.now],
    );
    return result.rows[0] ? authorizationCodeOf(result.rows[0]) : null;
  }

  async createOAuthToken(input: {
    id: string;
    tokenHash: string;
    kind: "access" | "refresh";
    clientId: string;
    userId: string;
    scope: string[];
    familyId: string;
    expiresAt: Date;
    now: Date;
  }): Promise<OAuthTokenRecord> {
    const result = await this.query<OAuthTokenRow>(
      `INSERT INTO nova.oauth_tokens
         (id, token_hash, kind, client_id, user_id, scope, family_id,
          expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        input.id,
        input.tokenHash,
        input.kind,
        input.clientId,
        input.userId,
        input.scope,
        input.familyId,
        input.expiresAt,
        input.now,
      ],
    );
    return oauthTokenOf(result.rows[0]!);
  }

  async getOAuthTokenByHash(tokenHash: string): Promise<OAuthTokenRecord | null> {
    const result = await this.query<OAuthTokenRow>(
      "SELECT * FROM nova.oauth_tokens WHERE token_hash = $1",
      [tokenHash],
    );
    return result.rows[0] ? oauthTokenOf(result.rows[0]) : null;
  }

  async rotateOAuthTokens(input: {
    oldRefreshId: string;
    access: {
      id: string;
      tokenHash: string;
      clientId: string;
      userId: string;
      scope: string[];
      familyId: string;
      expiresAt: Date;
    };
    refresh: {
      id: string;
      tokenHash: string;
      clientId: string;
      userId: string;
      scope: string[];
      familyId: string;
      expiresAt: Date;
    };
    now: Date;
  }): Promise<boolean> {
    return this.maybeTransaction(async (store) => {
      const tx = store as PostgresStore;
      const updated = await tx.query(
        `UPDATE nova.oauth_tokens
         SET revoked_at = $2, replaced_by = $3
         WHERE id = $1 AND kind = 'refresh'
           AND revoked_at IS NULL AND expires_at > $2`,
        [input.oldRefreshId, input.now, input.refresh.id],
      );
      if (updated.rowCount !== 1) return false;
      await tx.query(
        `INSERT INTO nova.oauth_tokens
           (id, token_hash, kind, client_id, user_id, scope, family_id,
            expires_at, created_at)
         VALUES ($1, $2, 'access', $3, $4, $5, $6, $7, $8)`,
        [
          input.access.id,
          input.access.tokenHash,
          input.access.clientId,
          input.access.userId,
          input.access.scope,
          input.access.familyId,
          input.access.expiresAt,
          input.now,
        ],
      );
      await tx.query(
        `INSERT INTO nova.oauth_tokens
           (id, token_hash, kind, client_id, user_id, scope, family_id,
            expires_at, created_at)
         VALUES ($1, $2, 'refresh', $3, $4, $5, $6, $7, $8)`,
        [
          input.refresh.id,
          input.refresh.tokenHash,
          input.refresh.clientId,
          input.refresh.userId,
          input.refresh.scope,
          input.refresh.familyId,
          input.refresh.expiresAt,
          input.now,
        ],
      );
      return true;
    });
  }

  async revokeOAuthTokensForUser(userId: string, now: Date): Promise<void> {
    await this.query(
      `UPDATE nova.oauth_tokens SET revoked_at = $2
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId, now],
    );
  }

  async revokeOAuthTokensForClient(
    userId: string,
    clientId: string,
    now: Date,
  ): Promise<void> {
    await this.query(
      `UPDATE nova.oauth_tokens SET revoked_at = $3
       WHERE user_id = $1 AND client_id = $2 AND revoked_at IS NULL`,
      [userId, clientId, now],
    );
  }

  async invalidateAuthorizationCodesForUser(
    userId: string,
    now: Date,
  ): Promise<void> {
    await this.query(
      `UPDATE nova.oauth_authorization_codes SET consumed_at = $2
       WHERE user_id = $1 AND consumed_at IS NULL`,
      [userId, now],
    );
  }

  async invalidateAuthorizationCodesForClient(
    userId: string,
    clientId: string,
    now: Date,
  ): Promise<void> {
    await this.query(
      `UPDATE nova.oauth_authorization_codes SET consumed_at = $3
       WHERE user_id = $1 AND client_id = $2 AND consumed_at IS NULL`,
      [userId, clientId, now],
    );
  }

  async revokeOAuthTokenFamily(familyId: string, now: Date): Promise<void> {
    await this.query(
      `UPDATE nova.oauth_tokens SET revoked_at = $2
       WHERE family_id = $1 AND revoked_at IS NULL`,
      [familyId, now],
    );
  }

  async upsertManagedMcp(input: {
    slug: string;
    name: string;
    audience: string;
    upstreamUrl: string;
    description: string;
    allowedScopes: string[];
    requiredAttributes: NjuIdentity;
    status: "published" | "disabled";
    now: Date;
  }): Promise<ManagedMcp> {
    const result = await this.query<ManagedMcpRow>(
      `INSERT INTO nova.managed_mcps
         (id, slug, name, audience, upstream_url, description, allowed_scopes,
          required_attributes, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $10)
       ON CONFLICT (slug) DO UPDATE
         SET name = EXCLUDED.name,
             audience = EXCLUDED.audience,
             upstream_url = EXCLUDED.upstream_url,
             description = EXCLUDED.description,
             allowed_scopes = EXCLUDED.allowed_scopes,
             required_attributes = EXCLUDED.required_attributes,
             status = EXCLUDED.status,
             updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [
        randomId(),
        input.slug,
        input.name,
        input.audience,
        input.upstreamUrl,
        input.description,
        input.allowedScopes,
        JSON.stringify(input.requiredAttributes),
        input.status,
        input.now,
      ],
    );
    return managedMcpOf(result.rows[0]!);
  }

  async getManagedMcpBySlug(slug: string): Promise<ManagedMcp | null> {
    const result = await this.query<ManagedMcpRow>(
      "SELECT * FROM nova.managed_mcps WHERE slug = $1",
      [slug],
    );
    return result.rows[0] ? managedMcpOf(result.rows[0]) : null;
  }

  async getManagedMcpByAudience(audience: string): Promise<ManagedMcp | null> {
    const result = await this.query<ManagedMcpRow>(
      "SELECT * FROM nova.managed_mcps WHERE audience = $1",
      [audience],
    );
    return result.rows[0] ? managedMcpOf(result.rows[0]) : null;
  }

  async getManagedMcpById(id: string): Promise<ManagedMcp | null> {
    const result = await this.query<ManagedMcpRow>(
      "SELECT * FROM nova.managed_mcps WHERE id = $1",
      [id],
    );
    return result.rows[0] ? managedMcpOf(result.rows[0]) : null;
  }

  async listPublishedManagedMcps(): Promise<ManagedMcp[]> {
    const result = await this.query<ManagedMcpRow>(
      "SELECT * FROM nova.managed_mcps WHERE status = 'published' ORDER BY name",
    );
    return result.rows.map(managedMcpOf);
  }

  async listManagedMcps(): Promise<ManagedMcp[]> {
    const result = await this.query<ManagedMcpRow>(
      "SELECT * FROM nova.managed_mcps ORDER BY name",
    );
    return result.rows.map(managedMcpOf);
  }

  async upsertInstallation(input: {
    userId: string;
    principal: Principal;
    managedMcpId: string;
    scopes: string[];
    now: Date;
  }): Promise<ManagedMcpInstallation> {
    const result = await this.query<InstallationRow>(
      `INSERT INTO nova.managed_mcp_installations
         (id, user_id, principal_kind, principal_id, managed_mcp_id, scopes,
          created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (user_id, principal_kind, principal_id, managed_mcp_id)
       DO UPDATE SET scopes = EXCLUDED.scopes, revoked_at = NULL
       RETURNING *`,
      [
        randomId(),
        input.userId,
        input.principal.kind,
        input.principal.id,
        input.managedMcpId,
        input.scopes,
        input.now,
      ],
    );
    return installationOf(result.rows[0]!);
  }

  async getInstallation(
    userId: string,
    principal: Principal,
    managedMcpId: string,
  ): Promise<ManagedMcpInstallation | null> {
    const result = await this.query<InstallationRow>(
      `SELECT * FROM nova.managed_mcp_installations
       WHERE user_id = $1 AND principal_kind = $2 AND principal_id = $3
         AND managed_mcp_id = $4`,
      [userId, principal.kind, principal.id, managedMcpId],
    );
    return result.rows[0] ? installationOf(result.rows[0]) : null;
  }

  async getInstallationById(id: string): Promise<ManagedMcpInstallation | null> {
    const result = await this.query<InstallationRow>(
      "SELECT * FROM nova.managed_mcp_installations WHERE id = $1",
      [id],
    );
    return result.rows[0] ? installationOf(result.rows[0]) : null;
  }

  async revokeInstallation(id: string, now: Date): Promise<void> {
    await this.maybeTransaction(async (store) => {
      const tx = store as PostgresStore;
      await tx.query(
        `UPDATE nova.managed_mcp_installations
         SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL`,
        [id, now],
      );
      await tx.query(
        `UPDATE nova.managed_mcp_sessions
         SET revoked_at = $2 WHERE installation_id = $1 AND revoked_at IS NULL`,
        [id, now],
      );
    });
  }

  async revokeManagedMcpForOAuthClient(input: {
    userId: string;
    clientId: string;
    now: Date;
  }): Promise<void> {
    await this.maybeTransaction(async (store) => {
      const tx = store as PostgresStore;
      await tx.query(
        `UPDATE nova.managed_mcp_installations SET revoked_at = $3
         WHERE user_id = $1 AND principal_kind = 'oauth_client'
           AND principal_id = $2 AND revoked_at IS NULL`,
        [input.userId, input.clientId, input.now],
      );
      await tx.query(
        `UPDATE nova.managed_mcp_sessions SET revoked_at = $3
         WHERE user_id = $1 AND principal_kind = 'oauth_client'
           AND principal_id = $2 AND revoked_at IS NULL`,
        [input.userId, input.clientId, input.now],
      );
    });
  }

  async listInstallationsForUser(userId: string): Promise<UserInstallation[]> {
    const result = await this.query<InstallationRow & ManagedMcpRow>(
      `SELECT i.id, i.user_id, i.principal_kind, i.principal_id,
              i.managed_mcp_id, i.scopes, i.created_at, i.revoked_at,
              m.slug AS m_slug, m.name AS m_name, m.audience AS m_audience,
              m.upstream_url AS m_upstream_url, m.description AS m_description,
              m.allowed_scopes AS m_allowed_scopes,
              m.required_attributes AS m_required_attributes, m.status AS m_status,
              m.created_at AS m_created_at, m.updated_at AS m_updated_at
       FROM nova.managed_mcp_installations i
       JOIN nova.managed_mcps m ON m.id = i.managed_mcp_id
       WHERE i.user_id = $1 AND i.revoked_at IS NULL
       ORDER BY m.name, i.principal_kind, i.principal_id`,
      [userId],
    );
    return result.rows.map((row) => ({
      installation: installationOf(row as InstallationRow),
      managedMcp: managedMcpOf({
        id: row.managed_mcp_id,
        slug: row.m_slug,
        name: row.m_name,
        audience: row.m_audience,
        upstream_url: row.m_upstream_url,
        description: row.m_description,
        allowed_scopes: row.m_allowed_scopes,
        required_attributes: row.m_required_attributes,
        status: row.m_status,
        created_at: row.m_created_at,
        updated_at: row.m_updated_at,
      } as ManagedMcpRow),
    }));
  }

  async putManagedSession(input: {
    sessionHash: string;
    managedMcpId: string;
    installationId: string;
    userId: string;
    principal: Principal;
    upstreamSessionEnvelope: string;
    expiresAt: Date;
    now: Date;
  }): Promise<void> {
    await this.query(
      `INSERT INTO nova.managed_mcp_sessions
         (session_hash, managed_mcp_id, installation_id, user_id,
          principal_kind, principal_id, upstream_session_envelope,
          created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (session_hash) DO UPDATE
         SET upstream_session_envelope = EXCLUDED.upstream_session_envelope,
             expires_at = EXCLUDED.expires_at,
             revoked_at = NULL`,
      [
        input.sessionHash,
        input.managedMcpId,
        input.installationId,
        input.userId,
        input.principal.kind,
        input.principal.id,
        input.upstreamSessionEnvelope,
        input.now,
        input.expiresAt,
      ],
    );
  }

  async getManagedSessionByHash(
    sessionHash: string,
  ): Promise<ManagedMcpSession | null> {
    const result = await this.query<ManagedSessionRow>(
      "SELECT * FROM nova.managed_mcp_sessions WHERE session_hash = $1",
      [sessionHash],
    );
    return result.rows[0] ? managedSessionOf(result.rows[0]) : null;
  }

  async deleteManagedSessionsForPrincipal(input: {
    userId: string;
    principal: Principal;
    managedMcpId: string;
    now: Date;
  }): Promise<void> {
    await this.query(
      `UPDATE nova.managed_mcp_sessions SET revoked_at = $5
       WHERE user_id = $1 AND principal_kind = $2 AND principal_id = $3
         AND managed_mcp_id = $4 AND revoked_at IS NULL`,
      [
        input.userId,
        input.principal.kind,
        input.principal.id,
        input.managedMcpId,
        input.now,
      ],
    );
  }

  async pruneManagedSessions(now: Date): Promise<void> {
    await this.query(
      "DELETE FROM nova.managed_mcp_sessions WHERE expires_at < $1",
      [now],
    );
  }

  async createFileDelivery(input: {
    id: string;
    userId: string;
    principal: Principal;
    managedMcpId: string;
    installationId: string;
    filename: string;
    boxPath: string;
    expiresAt: Date;
    now: Date;
  }): Promise<FileDelivery> {
    const result = await this.query<FileDeliveryRow>(
      `INSERT INTO nova.file_deliveries
         (id, user_id, principal_kind, principal_id, managed_mcp_id,
          installation_id, filename, box_path, created_at, expires_at,
          cleanup_status, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'active', $9)
       RETURNING *`,
      [
        input.id,
        input.userId,
        input.principal.kind,
        input.principal.id,
        input.managedMcpId,
        input.installationId,
        input.filename,
        input.boxPath,
        input.now,
        input.expiresAt,
      ],
    );
    return fileDeliveryOf(result.rows[0]!);
  }

  async getFileDeliveryForUser(
    userId: string,
    id: string,
  ): Promise<FileDelivery | null> {
    const result = await this.query<FileDeliveryRow>(
      "SELECT * FROM nova.file_deliveries WHERE user_id = $1 AND id = $2",
      [userId, id],
    );
    return result.rows[0] ? fileDeliveryOf(result.rows[0]) : null;
  }

  async beginFileDeliveryCleanupForUser(input: {
    userId: string;
    id: string;
    leaseOwner: string;
    leaseMs: number;
    now: Date;
  }): Promise<FileDelivery | null> {
    const leaseUntil = new Date(input.now.getTime() + input.leaseMs);
    const result = await this.query<FileDeliveryRow>(
      `UPDATE nova.file_deliveries
       SET cleanup_status = 'pending',
           cleanup_attempts = cleanup_attempts + 1,
           cleanup_error_code = NULL,
           cleanup_lease_owner = $3,
           cleanup_lease_until = $4,
           updated_at = $5
       WHERE id = $1 AND user_id = $2
         AND expires_at > $5
         AND (
           cleanup_status = 'active'
           OR (
             cleanup_status = 'pending'
             AND (cleanup_lease_until IS NULL OR cleanup_lease_until <= $5)
           )
         )
       RETURNING *`,
      [input.id, input.userId, input.leaseOwner, leaseUntil, input.now],
    );
    return result.rows[0] ? fileDeliveryOf(result.rows[0]) : null;
  }

  async leaseFileDeliveriesForCleanup(input: {
    now: Date;
    leaseOwner: string;
    leaseMs: number;
    limit: number;
  }): Promise<FileDelivery[]> {
    const leaseUntil = new Date(input.now.getTime() + input.leaseMs);
    const result = await this.query<FileDeliveryRow>(
      `WITH due AS (
         SELECT id
         FROM nova.file_deliveries
         WHERE (
           cleanup_status = 'pending'
           AND (cleanup_lease_until IS NULL OR cleanup_lease_until <= $1)
         )
         OR (
           cleanup_status = 'active'
           AND expires_at <= $1
         )
         ORDER BY expires_at
         LIMIT $4
         FOR UPDATE SKIP LOCKED
       )
       UPDATE nova.file_deliveries AS d
       SET cleanup_status = 'pending',
           cleanup_attempts = d.cleanup_attempts + 1,
           cleanup_error_code = NULL,
           cleanup_lease_owner = $2,
           cleanup_lease_until = $3,
           updated_at = $1
       FROM due
       WHERE d.id = due.id
       RETURNING d.*`,
      [input.now, input.leaseOwner, leaseUntil, input.limit],
    );
    return result.rows.map(fileDeliveryOf);
  }

  async markFileDeliveryCleanupComplete(input: {
    id: string;
    leaseOwner: string;
    now: Date;
  }): Promise<boolean> {
    const result = await this.query<{ id: string }>(
      `UPDATE nova.file_deliveries
       SET cleanup_status = 'done',
           cleanup_error_code = NULL,
           cleanup_lease_owner = NULL,
           cleanup_lease_until = NULL,
           deleted_at = $3,
           updated_at = $3
       WHERE id = $1
         AND cleanup_status = 'pending'
         AND cleanup_lease_owner = $2
       RETURNING id`,
      [input.id, input.leaseOwner, input.now],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async markFileDeliveryCleanupFailed(input: {
    id: string;
    leaseOwner: string;
    errorCode: string;
    now: Date;
    retryAt: Date;
  }): Promise<boolean> {
    const result = await this.query<{ id: string }>(
      `UPDATE nova.file_deliveries
       SET cleanup_error_code = $3,
           cleanup_lease_owner = NULL,
           cleanup_lease_until = $5,
           updated_at = $4
       WHERE id = $1
         AND cleanup_status = 'pending'
         AND cleanup_lease_owner = $2
       RETURNING id`,
      [input.id, input.leaseOwner, input.errorCode, input.now, input.retryAt],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async getCache<T>(key: string, now: Date): Promise<DataEnvelope<T> | null> {
    const result = await this.query<{ payload: DataEnvelope<T> }>(
      `SELECT payload FROM nova.data_cache
       WHERE cache_key = $1 AND expires_at > $2`,
      [key, now],
    );
    return result.rows[0]?.payload ?? null;
  }

  async setCache<T>(input: {
    key: string;
    userId: string;
    principal: Principal;
    envelope: DataEnvelope<T>;
    now: Date;
    expiresAt: Date;
  }): Promise<void> {
    await this.query(
      `INSERT INTO nova.data_cache
         (cache_key, user_id, principal_kind, principal_id, payload,
          created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
       ON CONFLICT (cache_key) DO UPDATE
         SET payload = EXCLUDED.payload,
             created_at = EXCLUDED.created_at,
             expires_at = EXCLUDED.expires_at`,
      [
        input.key,
        input.userId,
        input.principal.kind,
        input.principal.id,
        JSON.stringify(input.envelope),
        input.now,
        input.expiresAt,
      ],
    );
  }

  async recordAudit(event: {
    userId: string | null;
    principal: Principal | null;
    event: string;
    managedMcpId: string | null;
    namespace: string | null;
    resource: string | null;
    status: "ok" | "error";
    durationMs: number;
    sizeBytes: number | null;
    errorCode: string | null;
    createdAt: Date;
  }): Promise<void> {
    await this.query(
      `INSERT INTO nova.audit_events
         (user_id, principal_kind, principal_id, event, managed_mcp_id,
          namespace, resource, status, duration_ms, size_bytes, error_code, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        event.userId,
        event.principal?.kind ?? null,
        event.principal?.id ?? null,
        event.event,
        event.managedMcpId,
        event.namespace,
        event.resource,
        event.status,
        event.durationMs,
        event.sizeBytes,
        event.errorCode,
        event.createdAt,
      ],
    );
  }

  async deleteCacheForUser(userId: string): Promise<void> {
    await this.query("DELETE FROM nova.data_cache WHERE user_id = $1", [userId]);
  }
}

export function createStore(pool: Pool): Store {
  return new PostgresStore(pool, pool);
}
