import type {
  Agent,
  AgentSession,
  BoxConnection,
  DataEnvelope,
  FileDelivery,
  ManagedMcp,
  ManagedMcpInstallation,
  ManagedMcpSession,
  NjuIdentity,
  OAuthAuthorizationCode,
  OAuthClient,
  OAuthClientGrantView,
  OAuthClientLabel,
  OAuthTokenRecord,
  Principal,
  StoredNjuSession,
  User,
} from "../core/api.js";

export interface LoginState {
  id: string;
  stateHash: string;
  purpose: string;
  returnTo: string | null;
  userId: string | null;
  agentSessionId: string | null;
  createdAt: Date;
  expiresAt: Date;
  consumedAt: Date | null;
}

export interface UserInstallation {
  installation: ManagedMcpInstallation;
  managedMcp: ManagedMcp;
}

export interface Store {
  close(): Promise<void>;
  withTransaction<T>(run: (store: Store) => Promise<T>): Promise<T>;

  findOrCreateUser(input: {
    njuSub: string;
    identity: NjuIdentity;
    now: Date;
  }): Promise<User>;
  findUserById(id: string): Promise<User | null>;

  activateNjuSession(input: {
    sessionId: string;
    userId: string;
    castgcEnvelope: string;
    authTime: Date;
    now: Date;
  }): Promise<StoredNjuSession>;
  getActiveNjuSession(userId: string): Promise<StoredNjuSession | null>;
  requireActiveNjuSession(userId: string): Promise<StoredNjuSession>;
  getNjuSessionById(id: string): Promise<StoredNjuSession | null>;
  touchNjuSession(id: string, now: Date): Promise<void>;
  expireNjuSession(id: string, now: Date): Promise<void>;
  revokeNjuSessions(userId: string, now: Date): Promise<void>;
  leaseKeepaliveSessions(input: {
    now: Date;
    dueBefore: Date;
    leaseOwner: string;
    leaseMs: number;
    limit: number;
  }): Promise<StoredNjuSession[]>;
  releaseKeepaliveSession(id: string, leaseOwner: string): Promise<void>;

  createLoginState(input: {
    stateHash: string;
    purpose: string;
    returnTo: string | null;
    userId: string | null;
    agentSessionId: string | null;
    expiresAt: Date;
    now: Date;
  }): Promise<LoginState>;
  consumeLoginState(input: {
    stateHash: string;
    purpose: string;
    now: Date;
  }): Promise<LoginState | null>;
  deleteExpiredLoginStates(now: Date): Promise<void>;

  getBoxConnection(userId: string): Promise<BoxConnection | null>;
  saveBoxConnection(input: {
    userId: string;
    repoId: string;
    tokenEnvelope: string;
    now: Date;
  }): Promise<BoxConnection>;
  recordBoxConnectionFailure(input: {
    userId: string;
    errorCode: string;
    now: Date;
  }): Promise<BoxConnection>;
  recordBoxConnectionAttemptFailure(input: {
    userId: string;
    errorCode: string;
    now: Date;
  }): Promise<BoxConnection | null>;
  deleteBoxConnection(userId: string): Promise<void>;

  findOrCreateAgent(input: {
    userId: string;
    clientName: string;
    now: Date;
  }): Promise<Agent>;
  findAgentById(id: string): Promise<Agent | null>;
  listAgentsForUser(userId: string): Promise<Agent[]>;

  createAgentSession(input: {
    tokenHash: string;
    clientName: string;
    expiresAt: Date;
    now: Date;
  }): Promise<AgentSession>;
  getAgentSessionByHash(tokenHash: string): Promise<AgentSession | null>;
  getAgentSessionById(id: string): Promise<AgentSession | null>;
  bindAgentSession(input: {
    id: string;
    userId: string;
    agentId: string;
    now: Date;
    expiresAt: Date;
  }): Promise<AgentSession | null>;
  touchAgentSession(id: string, now: Date): Promise<void>;
  revokeAgentSession(id: string, now: Date): Promise<void>;
  revokeAgentSessionsForUser(userId: string, now: Date): Promise<void>;

  createOAuthClient(input: {
    clientId: string;
    clientSecretHash: string | null;
    clientName: string;
    redirectUris: string[];
    grantTypes: string[];
    tokenEndpointAuthMethod: OAuthClient["tokenEndpointAuthMethod"];
    now: Date;
  }): Promise<OAuthClient>;
  getOAuthClient(clientId: string): Promise<OAuthClient | null>;
  listOAuthClientGrantsForUser(userId: string): Promise<OAuthClientGrantView[]>;
  userHasOAuthClient(userId: string, clientId: string): Promise<boolean>;
  upsertOAuthClientLabel(input: {
    userId: string;
    clientId: string;
    deviceLabel: string;
    now: Date;
  }): Promise<OAuthClientLabel>;
  deleteOAuthClientLabel(userId: string, clientId: string): Promise<void>;
  deleteOAuthClientLabelsForUser(userId: string): Promise<void>;
  listOAuthGrantScopes(
    userId: string,
    clientId: string,
    now: Date,
  ): Promise<string[]>;
  createAuthorizationCode(input: {
    codeHash: string;
    clientId: string;
    userId: string;
    redirectUri: string;
    codeChallenge: string;
    codeChallengeMethod: "S256";
    scope: string[];
    expiresAt: Date;
    now: Date;
  }): Promise<OAuthAuthorizationCode>;
  consumeAuthorizationCode(input: {
    codeHash: string;
    clientId: string;
    redirectUri: string;
    now: Date;
  }): Promise<OAuthAuthorizationCode | null>;
  createOAuthToken(input: {
    id: string;
    tokenHash: string;
    kind: "access" | "refresh";
    clientId: string;
    userId: string;
    scope: string[];
    familyId: string;
    expiresAt: Date;
    now: Date;
  }): Promise<OAuthTokenRecord>;
  getOAuthTokenByHash(tokenHash: string): Promise<OAuthTokenRecord | null>;
  rotateOAuthTokens(input: {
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
  }): Promise<boolean>;
  revokeOAuthTokensForUser(userId: string, now: Date): Promise<void>;
  revokeOAuthTokensForClient(
    userId: string,
    clientId: string,
    now: Date,
  ): Promise<void>;
  invalidateAuthorizationCodesForUser(userId: string, now: Date): Promise<void>;
  invalidateAuthorizationCodesForClient(
    userId: string,
    clientId: string,
    now: Date,
  ): Promise<void>;
  revokeOAuthTokenFamily(familyId: string, now: Date): Promise<void>;

  upsertManagedMcp(input: {
    slug: string;
    name: string;
    audience: string;
    upstreamUrl: string;
    description: string;
    allowedScopes: string[];
    requiredAttributes: NjuIdentity;
    status: "published" | "disabled";
    now: Date;
  }): Promise<ManagedMcp>;
  getManagedMcpBySlug(slug: string): Promise<ManagedMcp | null>;
  getManagedMcpByAudience(audience: string): Promise<ManagedMcp | null>;
  getManagedMcpById(id: string): Promise<ManagedMcp | null>;
  listPublishedManagedMcps(): Promise<ManagedMcp[]>;
  listManagedMcps(): Promise<ManagedMcp[]>;

  upsertInstallation(input: {
    userId: string;
    principal: Principal;
    managedMcpId: string;
    scopes: string[];
    now: Date;
  }): Promise<ManagedMcpInstallation>;
  getInstallation(
    userId: string,
    principal: Principal,
    managedMcpId: string,
  ): Promise<ManagedMcpInstallation | null>;
  getInstallationById(id: string): Promise<ManagedMcpInstallation | null>;
  revokeInstallation(id: string, now: Date): Promise<void>;
  revokeManagedMcpForOAuthClient(input: {
    userId: string;
    clientId: string;
    now: Date;
  }): Promise<void>;
  listInstallationsForUser(userId: string): Promise<UserInstallation[]>;

  putManagedSession(input: {
    sessionHash: string;
    managedMcpId: string;
    installationId: string;
    userId: string;
    principal: Principal;
    upstreamSessionEnvelope: string;
    expiresAt: Date;
    now: Date;
  }): Promise<void>;
  getManagedSessionByHash(sessionHash: string): Promise<ManagedMcpSession | null>;
  deleteManagedSessionsForPrincipal(input: {
    userId: string;
    principal: Principal;
    managedMcpId: string;
    now: Date;
  }): Promise<void>;
  pruneManagedSessions(now: Date): Promise<void>;

  createFileDelivery(input: {
    id: string;
    userId: string;
    principal: Principal;
    managedMcpId: string;
    installationId: string;
    filename: string;
    boxPath: string;
    expiresAt: Date;
    now: Date;
  }): Promise<FileDelivery>;
  getFileDeliveryForUser(
    userId: string,
    id: string,
  ): Promise<FileDelivery | null>;
  beginFileDeliveryCleanupForUser(input: {
    userId: string;
    id: string;
    leaseOwner: string;
    leaseMs: number;
    now: Date;
  }): Promise<FileDelivery | null>;
  leaseFileDeliveriesForCleanup(input: {
    now: Date;
    leaseOwner: string;
    leaseMs: number;
    limit: number;
  }): Promise<FileDelivery[]>;
  markFileDeliveryCleanupComplete(input: {
    id: string;
    leaseOwner: string;
    now: Date;
  }): Promise<boolean>;
  markFileDeliveryCleanupFailed(input: {
    id: string;
    leaseOwner: string;
    errorCode: string;
    now: Date;
    retryAt: Date;
  }): Promise<boolean>;

  getCache<T>(key: string, now: Date): Promise<DataEnvelope<T> | null>;
  setCache<T>(input: {
    key: string;
    userId: string;
    principal: Principal;
    envelope: DataEnvelope<T>;
    now: Date;
    expiresAt: Date;
  }): Promise<void>;
  deleteCacheForUser(userId: string): Promise<void>;
  recordAudit(event: {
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
  }): Promise<void>;
}
