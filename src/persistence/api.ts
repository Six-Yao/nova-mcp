/**
 * Public persistence boundary.
 *
 * Application modules may import these coarse-grained ports and the narrow
 * read models they exchange. They must not import `store.ts`, `query.ts`,
 * `statements/*` or any SQL-bearing file.
 */
import type {
  NewAgentLoginRequestInput,
  NewManagedMcpInput,
  NewManagedMcpInstallationInput,
  NewManagedMcpSessionInput,
  NewAgentSessionInput,
  NewOAuthAuthorizationCodeInput,
  NewOAuthClientInput,
  NewOAuthTokenInput,
  NewSessionInput,
  EventInput,
} from './types.js';
import type {
  AgentRecord,
  AgentSessionRecord,
  FoundAgentLoginRequest,
  FoundAgentSession,
  FoundOAuthToken,
  ManagedMcpInstallationRecord,
  ManagedMcpInstallationViewRecord,
  ManagedMcpRecord,
  ManagedMcpSessionRecord,
  OAuthAuthorizationCodeRecord,
  OAuthClientGrantRecord,
  OAuthClientRecord,
  PersonSelfRecord,
  SessionRecord,
  UserRecord,
} from './records.js';

export { Store } from './store.js';
export { createPool, pingDatabase } from './pool.js';
export { assertDatabaseProvisioned } from './provisioning.js';
export { runMigrations } from './migrate.js';
export type { MigrationOptions, MigrationResult } from './migrate.js';
export type {
  AgentRecord,
  AgentSessionRecord,
  FoundAgentLoginRequest,
  FoundAgentSession,
  FoundOAuthToken,
  ManagedMcpInstallationRecord,
  ManagedMcpInstallationViewRecord,
  ManagedMcpRecord,
  ManagedMcpSessionRecord,
  OAuthAuthorizationCodeRecord,
  OAuthClientGrantRecord,
  OAuthClientRecord,
  OAuthTokenRecord,
  PersonSelfRecord,
  SessionRecord,
  UserRecord,
} from './records.js';

/** A single user read needed by OAuth. */
export interface UserReader {
  getUser(userId: string): Promise<UserRecord | null>;
}

export interface UserStore extends UserReader {
  findUserByUsername(username: string): Promise<UserRecord | null>;
  upsertUser(
    username: string,
    displayName: string | null,
    identity: Record<string, string | string[]>,
  ): Promise<UserRecord>;
  updateIdentity(
    userId: string,
    identity: Record<string, string | string[]>,
    displayName: string | null,
  ): Promise<UserRecord>;
  touchUser(userId: string): Promise<void>;
  getUserIdentity(userId: string): Promise<Record<string, string | string[]>>;
}

export interface SessionReader {
  getLiveSession(userId: string): Promise<SessionRecord | null>;
}

export interface SessionStore extends SessionReader {
  createSession(input: NewSessionInput): Promise<SessionRecord>;
  getLatestSession(userId: string): Promise<SessionRecord | null>;
  getSession(sessionId: string): Promise<SessionRecord | null>;
  markSessionValid(sessionId: string, nextCheckAt: Date): Promise<void>;
  markSessionInvalid(sessionId: string, code: string, message: string): Promise<void>;
  markSessionCheckedWithRetry(
    sessionId: string,
    owner: string,
    code: string,
    message: string,
    nextCheckAt: Date,
  ): Promise<void>;
  markSessionLoggedOut(userId: string): Promise<void>;
  claimDueSession(owner: string, leaseSeconds: number): Promise<SessionRecord | null>;
  releaseSessionLease(sessionId: string, owner: string): Promise<void>;
}

export interface AgentStore {
  createAgentSession(input: NewAgentSessionInput): Promise<AgentSessionRecord>;
  findAgentSessionByHash(hash: Buffer): Promise<FoundAgentSession | null>;
  touchAgentSession(sessionId: string): Promise<void>;
  bindAgentSessionUser(
    sessionId: string,
    userId: string,
    agentName: string,
  ): Promise<AgentSessionRecord | null>;
  listActiveAgents(userId: string): Promise<AgentRecord[]>;
  findActiveAgent(userId: string, agentId: string): Promise<AgentRecord | null>;
  clearAgentLoginRequestsForUser(userId: string): Promise<void>;
  clearAgentSessionsForUser(userId: string): Promise<number>;
  revokeAgentSession(sessionId: string): Promise<boolean>;
  countAgentSessions(userId: string): Promise<number>;
  createAgentLoginRequest(input: NewAgentLoginRequestInput): Promise<void>;
  findAgentLoginRequestByStateHash(hash: Buffer): Promise<FoundAgentLoginRequest | null>;
  claimAgentLogin(hash: Buffer): Promise<FoundAgentLoginRequest | null>;
  releaseAgentLogin(hash: Buffer): Promise<void>;
  deleteExpiredAgentSessions(
    graceSeconds?: number,
  ): Promise<{ sessions: number; loginRequests: number }>;
}

export interface ManagedMcpStore {
  upsertManagedMcp(input: NewManagedMcpInput): Promise<ManagedMcpRecord>;
  listPublishedManagedMcps(): Promise<ManagedMcpRecord[]>;
  findManagedMcpBySlug(slug: string): Promise<ManagedMcpRecord | null>;
  findManagedMcpByAudience(audience: string): Promise<ManagedMcpRecord | null>;
  findActiveInstallation(
    managedMcpId: string,
    principalKind: 'agent' | 'oauth_client',
    principalId: string,
    userId: string,
  ): Promise<ManagedMcpInstallationRecord | null>;
  listInstallationsForUser(userId: string): Promise<ManagedMcpInstallationViewRecord[]>;
  installManagedMcp(
    input: NewManagedMcpInstallationInput,
  ): Promise<ManagedMcpInstallationRecord>;
  revokeManagedMcpInstallation(
    managedMcpId: string,
    principalKind: 'agent' | 'oauth_client',
    principalId: string,
    userId: string,
  ): Promise<boolean>;
  createManagedMcpSession(input: NewManagedMcpSessionInput): Promise<ManagedMcpSessionRecord>;
  findManagedMcpSession(
    hash: Buffer,
    managedMcpId: string,
  ): Promise<ManagedMcpSessionRecord | null>;
  touchManagedMcpSession(sessionId: string): Promise<void>;
  updateManagedMcpSessionUpstream(
    sessionId: string,
    sealed: string | null,
  ): Promise<ManagedMcpSessionRecord | null>;
  deleteManagedMcpSession(hash: Buffer, managedMcpId: string): Promise<number>;
  deleteManagedMcpSessionsForAgentSession(agentSessionId: string): Promise<number>;
  deleteExpiredManagedMcpSessions(graceSeconds?: number): Promise<number>;
}

export interface OAuthClientGrantStore {
  listOAuthClientGrants(userId: string): Promise<OAuthClientGrantRecord[]>;
}

export interface EventStore {
  recordEvent(event: EventInput): Promise<void>;
}

/**
 * The only approved way to read a person's own people projection. The person id
 * is the caller's authenticated user id; the implementation selects that
 * person's opaque role for the transaction and then reads people.v_self_*,
 * which cannot be pointed at another row.
 */
export interface PersonSelfReader {
  readSelfPerson(personId: string): Promise<PersonSelfRecord | null>;
}

/** Everything the auth module needs. */
export interface AuthStore
  extends UserStore,
    SessionStore,
    AgentStore,
    EventStore,
    PersonSelfReader,
    ManagedMcpStore,
    OAuthClientGrantStore {}

export interface OAuthRepository {
  createOAuthClient(input: NewOAuthClientInput): Promise<OAuthClientRecord>;
  getOAuthClient(clientId: string): Promise<OAuthClientRecord | null>;
  touchOAuthClient(clientId: string): Promise<void>;
  createOAuthAuthorizationCode(input: NewOAuthAuthorizationCodeInput): Promise<void>;
  findOAuthAuthorizationCodeByHash(
    hash: Buffer,
    clientId: string,
  ): Promise<OAuthAuthorizationCodeRecord | null>;
  consumeOAuthAuthorizationCode(input: {
    codeHash: Buffer;
    clientId: string;
    redirectUri: string | null;
  }): Promise<OAuthAuthorizationCodeRecord | null>;
  createOAuthTokenPair(access: NewOAuthTokenInput, refresh: NewOAuthTokenInput): Promise<void>;
  rotateOAuthRefreshToken(input: {
    oldTokenId: string;
    access: NewOAuthTokenInput;
    refresh: NewOAuthTokenInput;
  }): Promise<boolean>;
  findOAuthAccessTokenByHash(hash: Buffer): Promise<FoundOAuthToken | null>;
  findOAuthRefreshTokenByHash(hash: Buffer): Promise<FoundOAuthToken | null>;
  touchOAuthToken(tokenId: string): Promise<void>;
  revokeOAuthTokenByHash(hash: Buffer, clientId: string): Promise<boolean>;
  revokeOAuthTokensForUser(userId: string): Promise<number>;
  countOAuthGrants(userId: string): Promise<number>;
  deleteExpiredOAuthArtifacts(
    graceSeconds?: number,
  ): Promise<{ codes: number; tokens: number; clients: number }>;
}

/** Everything the OAuth module needs. */
export interface OAuthStore extends UserReader, OAuthRepository {}
