import type { Pool } from 'pg';
import { createStatements, type Statements } from './statements/index.js';
import { personRoleName } from './statements/people.js';
import { withTransaction } from './pool.js';
import type {
  AgentSessionRecord,
  FoundAgentLoginRequest,
  FoundAgentSession,
  FoundOAuthToken,
  OAuthAuthorizationCodeRecord,
  OAuthClientRecord,
  PersonSelfRecord,
  SessionRecord,
  UserRecord,
} from './records.js';
import type {
  EventInput,
  NewAgentLoginRequestInput,
  NewAgentSessionInput,
  NewOAuthAuthorizationCodeInput,
  NewOAuthClientInput,
  NewOAuthTokenInput,
  NewSessionInput,
} from './types.js';

function assertPrincipalMatches(personId: string, roleName: string | null | undefined): void {
  if (roleName && roleName !== personRoleName(personId)) {
    throw new Error('people principal does not match the person id');
  }
}

/**
 * Nova persistence orchestration.
 *
 * SQL shapes live in `statements/`; this class owns transactions, lock ordering,
 * and the small amount of mapping between database rows and domain values.
 * Methods only pass identifiers and values into named statements.
 */
export class Store {
  private readonly db: Statements;

  constructor(private readonly pool: Pool) {
    this.db = createStatements(pool);
  }

  private transaction<T>(fn: (tx: Statements) => Promise<T>): Promise<T> {
    return withTransaction(this.pool, (client) => fn(createStatements(client)));
  }

  // ---- users ----
  async getUser(userId: string): Promise<UserRecord | null> {
    return this.db.activeUserById(userId).row();
  }

  async findUserByUsername(username: string): Promise<UserRecord | null> {
    return this.db.activeUserByUsername(username).row();
  }

  /**
   * Create the Nova user lazily on first successful CAS login. The CAS
   * principal is unique across the deployment, so two people cannot share one
   * upstream session.
   */
  async upsertUser(
    username: string,
    displayName: string | null,
    identity: Record<string, string | string[]>,
  ): Promise<UserRecord> {
    return this.transaction(async (tx) => {
      const user = await tx
        .upsertUser(username, displayName, identity)
        .required('user statement returned no row');
      await tx.recordPersonIdentity(user.id, identity).execute();
      const principal = await tx.ensurePersonPrincipal(user.id).row();
      assertPrincipalMatches(user.id, principal?.role_name);
      return user;
    });
  }

  async updateIdentity(
    userId: string,
    identity: Record<string, string | string[]>,
    displayName: string | null,
  ): Promise<UserRecord> {
    return this.transaction(async (tx) => {
      const user = await tx
        .updateUserIdentity(userId, identity, displayName)
        .required('user statement returned no row');
      await tx.recordPersonIdentity(user.id, identity).execute();
      const principal = await tx.ensurePersonPrincipal(user.id).row();
      assertPrincipalMatches(user.id, principal?.role_name);
      return user;
    });
  }

  async touchUser(userId: string): Promise<void> {
    await this.db.touchUser(userId).execute();
  }

  /**
   * Read the current person's own projection. The person id selects the
   * transaction role, but the SQL self views do not accept a target id: the
   * database decides the row from current_user. A missing principal, a
   * disabled principal, or a disabled person yields null instead of falling
   * back to the shared gateway identity.
   */
  async readSelfPerson(personId: string): Promise<PersonSelfRecord | null> {
    // PostgreSQL renders uuid columns lowercase. Accept either spelling from a
    // caller, but compare rows against the canonical form.
    const expectedRole = personRoleName(personId);
    const canonicalPersonId = personId.toLowerCase();
    return this.transaction(async (tx) => {
      const principal = await tx.principalForPerson(canonicalPersonId).row();
      if (!principal?.role_name) return null;
      if (principal.role_name !== expectedRole) {
        throw new Error('people principal does not match the person id');
      }

      await tx.setLocalRole(principal.role_name).execute();
      const profile = await tx.selfProfile().row();
      if (!profile) return null;
      if (profile.person_id !== canonicalPersonId) {
        throw new Error('self profile row belongs to another person');
      }

      const contact = await tx.selfContact().row();
      const identity = await tx.selfIdentity().rows();
      if (contact && contact.person_id !== canonicalPersonId) {
        throw new Error('self contact row belongs to another person');
      }
      if (identity.some((row) => row.person_id !== canonicalPersonId)) {
        throw new Error('self identity row belongs to another person');
      }

      return { profile, contact, identity };
    });
  }

  // ---- sessions ----
  async createSession(input: NewSessionInput): Promise<SessionRecord> {
    return this.transaction(async (tx) => {
      // Serialize logins for one user. Without this, two concurrent first
      // logins can both insert an active session and leave two live CASTGCs.
      await tx.lockUser(input.userId).rows();
      await tx.supersedeSessions(input.userId).execute();
      return tx.insertSession(input).inserted();
    });
  }

  async getLiveSession(userId: string): Promise<SessionRecord | null> {
    return this.db.liveSession(userId).row();
  }

  async getLatestSession(userId: string): Promise<SessionRecord | null> {
    return this.db.latestSession(userId).row();
  }

  async getSession(sessionId: string): Promise<SessionRecord | null> {
    return this.db.sessionById(sessionId).row();
  }

  async markSessionValid(sessionId: string, nextCheckAt: Date): Promise<void> {
    await this.db.markSessionValid(sessionId, nextCheckAt).execute();
  }

  async markSessionInvalid(sessionId: string, code: string, message: string): Promise<void> {
    await this.db.markSessionInvalid(sessionId, code, message).execute();
  }

  async markSessionCheckedWithRetry(
    sessionId: string,
    owner: string,
    code: string,
    message: string,
    nextCheckAt: Date,
  ): Promise<void> {
    await this.db
      .markSessionCheckedWithRetry(sessionId, owner, code, message, nextCheckAt)
      .execute();
  }

  async markSessionLoggedOut(userId: string): Promise<void> {
    await this.db.markSessionLoggedOut(userId).execute();
  }

  /** Lease one due session. SKIP LOCKED makes multiple replicas safe. */
  async claimDueSession(owner: string, leaseSeconds: number): Promise<SessionRecord | null> {
    return this.db.claimDueSession(owner, leaseSeconds).row();
  }

  async releaseSessionLease(sessionId: string, owner: string): Promise<void> {
    await this.db.releaseSessionLease(sessionId, owner).execute();
  }

  // ---- agents ----
  async createAgentSession(input: NewAgentSessionInput): Promise<AgentSessionRecord> {
    return this.db.insertAgentSession(input).inserted();
  }

  async findAgentSessionByHash(hash: Buffer): Promise<FoundAgentSession | null> {
    const row = await this.db.findAgentSessionByHash(hash).row();
    if (!row) return null;
    const { auth_user_id, auth_username, auth_display_name, ...session } = row;
    return {
      session,
      user: auth_user_id
        ? { id: auth_user_id, username: auth_username, display_name: auth_display_name }
        : null,
    };
  }

  async touchAgentSession(sessionId: string): Promise<void> {
    await this.db.touchAgentSession(sessionId).execute();
  }

  async bindAgentSessionUser(sessionId: string, userId: string): Promise<AgentSessionRecord | null> {
    return this.db.bindAgentSessionUser(sessionId, userId).row();
  }

  async clearAgentLoginRequestsForUser(userId: string): Promise<void> {
    await this.db.clearAgentLoginRequestsForUser(userId).execute();
  }

  async clearAgentSessionsForUser(userId: string): Promise<number> {
    const rows = await this.db.clearAgentSessionsForUser(userId).rows();
    return rows.length;
  }

  async revokeAgentSession(sessionId: string): Promise<boolean> {
    const rows = await this.db.revokeAgentSession(sessionId).rows();
    return rows.length > 0;
  }

  async countAgentSessions(userId: string): Promise<number> {
    return this.db.countAgentSessions(userId).value();
  }

  async createAgentLoginRequest(input: NewAgentLoginRequestInput): Promise<void> {
    await this.transaction(async (tx) => {
      const session = await tx.lockAgentSession(input.agentSessionId).row();
      if (!session) throw new Error('Agent session disappeared before login started.');
      await tx.consumeAgentLoginRequests(input.agentSessionId).execute();
      await tx.insertAgentLoginRequest(input).inserted();
    });
  }

  async findAgentLoginRequestByStateHash(hash: Buffer): Promise<FoundAgentLoginRequest | null> {
    const row = await this.db.findAgentLoginRequestByStateHash(hash).row();
    if (!row) return null;
    return {
      request: { expires_at: row.expires_at },
      session: {
        id: row.session_id,
        client_name: row.client_name,
        client_version: row.client_version,
      },
    };
  }

  /**
   * Consume a one-time state before contacting CAS. This prevents two
   * concurrent submissions from both logging in and racing to replace the
   * user's NJU session. The caller releases the claim if CAS rejects the
   * credentials so the user can retry the same link.
   */
  async claimAgentLogin(hash: Buffer): Promise<FoundAgentLoginRequest | null> {
    return this.transaction(async (tx) => {
      const request = await tx.claimAgentLoginRequest(hash).row();
      if (!request) return null;
      const session = await tx.activeAgentSessionById(request.agent_session_id).row();
      if (!session) return null;
      return { request, session };
    });
  }

  /**
   * Allow retry after a failed CAS login. Only an unbound session is released,
   * so a successfully authorized Agent can never be detached by a late error.
   */
  async releaseAgentLogin(hash: Buffer): Promise<void> {
    await this.db.releaseAgentLogin(hash).execute();
  }

  /**
   * Expired Agent sessions are retained for a short grace window so support
   * can correlate recent failures, then removed. Login requests cascade.
   */
  async deleteExpiredAgentSessions(
    graceSeconds = 7 * 24 * 60 * 60,
  ): Promise<{ sessions: number; loginRequests: number }> {
    return this.transaction(async (tx) => {
      const loginRequests = await tx
        .deleteExpiredAgentLoginRequests(graceSeconds)
        .affected();
      const sessions = await tx.deleteExpiredAgentSessions(graceSeconds).affected();
      return { sessions, loginRequests };
    });
  }

  // ---- oauth ----
  async createOAuthClient(input: NewOAuthClientInput): Promise<OAuthClientRecord> {
    return this.db.insertOAuthClient(input).inserted();
  }

  async getOAuthClient(clientId: string): Promise<OAuthClientRecord | null> {
    return this.db.oauthClientById(clientId).row();
  }

  async touchOAuthClient(clientId: string): Promise<void> {
    await this.db.touchOAuthClient(clientId).execute();
  }

  async createOAuthAuthorizationCode(input: NewOAuthAuthorizationCodeInput): Promise<void> {
    await this.db.insertAuthorizationCode(input).inserted();
  }

  async findOAuthAuthorizationCodeByHash(
    hash: Buffer,
    clientId: string,
  ): Promise<OAuthAuthorizationCodeRecord | null> {
    return this.db.authorizationCodeByHash(hash, clientId).row();
  }

  /** Atomically consume a one-time code; a second exchange gets null. */
  async consumeOAuthAuthorizationCode(input: {
    codeHash: Buffer;
    clientId: string;
    redirectUri: string | null;
  }): Promise<OAuthAuthorizationCodeRecord | null> {
    return this.db.consumeAuthorizationCode(input).row();
  }

  async createOAuthTokenPair(
    access: NewOAuthTokenInput,
    refresh: NewOAuthTokenInput,
  ): Promise<void> {
    await this.transaction(async (tx) => {
      await this.insertToken(tx, access);
      await this.insertToken(tx, refresh);
    });
  }

  /**
   * Rotate a refresh token in one transaction. The `for update` lock makes a
   * concurrent replay of the old token fail even across replicas.
   */
  async rotateOAuthRefreshToken(input: {
    oldTokenId: string;
    access: NewOAuthTokenInput;
    refresh: NewOAuthTokenInput;
  }): Promise<boolean> {
    return this.transaction(async (tx) => {
      const row = await tx.lockRefreshToken(input.oldTokenId).row();
      if (!row) return false;
      await tx.revokeOAuthToken(input.oldTokenId).execute();
      await this.insertToken(tx, input.access);
      await this.insertToken(tx, input.refresh);
      return true;
    });
  }

  async findOAuthAccessTokenByHash(hash: Buffer): Promise<FoundOAuthToken | null> {
    return this.findOAuthTokenByHash(hash, 'access');
  }

  async findOAuthRefreshTokenByHash(hash: Buffer): Promise<FoundOAuthToken | null> {
    return this.findOAuthTokenByHash(hash, 'refresh');
  }

  async touchOAuthToken(tokenId: string): Promise<void> {
    await this.db.touchOAuthToken(tokenId).execute();
  }

  async revokeOAuthTokenByHash(hash: Buffer, clientId: string): Promise<boolean> {
    const rows = await this.db.revokeOAuthTokenByHash(hash, clientId).rows();
    return rows.length > 0;
  }

  async revokeOAuthTokensForUser(userId: string): Promise<number> {
    const rows = await this.db.revokeOAuthTokensForUser(userId).rows();
    return rows.length;
  }

  async countOAuthGrants(userId: string): Promise<number> {
    return this.db.countOAuthGrants(userId).value();
  }

  async deleteExpiredOAuthArtifacts(
    graceSeconds = 24 * 60 * 60,
  ): Promise<{ codes: number; tokens: number; clients: number }> {
    return this.transaction(async (tx) => {
      const codes = await tx.deleteExpiredAuthorizationCodes(graceSeconds).affected();
      const tokens = await tx.deleteExpiredOAuthTokens(graceSeconds).affected();
      const clients = await tx.deleteOrphanOAuthClients().affected();
      return { codes, tokens, clients };
    });
  }

  private async findOAuthTokenByHash(
    hash: Buffer,
    type: 'access' | 'refresh',
  ): Promise<FoundOAuthToken | null> {
    const row = await this.db.oauthTokenByHash(hash, type).row();
    if (!row) return null;
    const { auth_user_id, auth_username, auth_display_name, ...token } = row;
    return {
      token,
      user: {
        id: auth_user_id,
        username: auth_username,
        display_name: auth_display_name,
      },
    };
  }

  private async insertToken(tx: Statements, input: NewOAuthTokenInput): Promise<void> {
    await tx.insertOAuthToken(input).inserted();
  }

  // ---- events ----
  async recordEvent(event: EventInput): Promise<void> {
    await this.db.insertEvent(event).inserted();
  }
}
