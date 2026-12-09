import type {
  Agent,
  AgentSession,
  AuthContext,
  DataEnvelope,
  InstallationId,
  ManagedMcp,
  ManagedMcpInstallation,
  ManagedMcpSession,
  NjuSession,
  Principal,
  StoredNjuSession,
  User,
} from "./domain.js";

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

export interface SessionLookup {
  requireActive(userId: string): Promise<NjuSession>;
}

export interface OAuthGrantAdmin {
  revokeUser(userId: string): Promise<void>;
  revokeClient(userId: string, clientId: string): Promise<void>;
}

export interface NjuSessionHandle {
  fetch(input: string | URL, init?: RequestInit): Promise<Response>;
}

export interface NjuSessionAccess {
  hasActive(userId: string): Promise<boolean>;
  withSession<T>(
    userId: string,
    allowedOrigins: readonly string[],
    run: (handle: NjuSessionHandle) => Promise<T>,
  ): Promise<T>;
}

export interface DataCachePort {
  get<T>(key: string, now: Date): Promise<DataEnvelope<T> | null>;
  set<T>(key: string, envelope: DataEnvelope<T>, expiresAt: Date): Promise<void>;
}

export interface AuditPort {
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
    details?: Record<string, unknown> | null;
    createdAt: Date;
  }): Promise<void>;
}

export type BrowserCloseReason =
  | "client_closed"
  | "idle_timeout"
  | "max_lifetime"
  | "max_actions"
  | "heartbeat_lost"
  | "uninstalled"
  | "logout"
  | "oauth_revoked"
  | "agent_session_ended"
  | "process_crash"
  | "shutdown";

export interface BrowserSessionAccessInput {
  userId: string;
  principal: Principal;
  managedMcpId: string;
  installationId: string;
  scopes: string[];
}

export interface BrowserSessionGrant {
  userId: string;
  principal: Principal;
  managedMcp: ManagedMcp;
  installation: ManagedMcpInstallation;
  session: StoredNjuSession;
  scopes: string[];
  castgc: string;
}

export interface BrowserSessionAccess {
  authorize(input: BrowserSessionAccessInput): Promise<BrowserSessionGrant>;
}

export interface BrowserSessionControl {
  closeForUser(userId: string, reason: BrowserCloseReason): Promise<void>;
  closeForPrincipal(
    userId: string,
    principal: Principal,
    reason: BrowserCloseReason,
  ): Promise<void>;
  closeForInstallation(
    installationId: string,
    reason: BrowserCloseReason,
  ): Promise<void>;
}

export interface BrowserTokenIssuer {
  issue(
    context: AuthContext,
    managedMcp: ManagedMcp,
    installation: ManagedMcpInstallation,
  ): Promise<{ token: string; expiresAt: Date } | null>;
}

export interface AuthorizationLookup {
  getInstallation(
    userId: string,
    principal: Principal,
    managedMcpId: string,
  ): Promise<ManagedMcpInstallation | null>;
  getInstallationById(id: InstallationId): Promise<ManagedMcpInstallation | null>;
  getManagedMcpById(id: string): Promise<ManagedMcp | null>;
  findUserById(id: string): Promise<User | null>;
}

export interface ManagedMcpAdmin {
  upsertManagedMcp(input: {
    slug: string;
    name: string;
    audience: string;
    upstreamUrl: string;
    description: string;
    allowedScopes: string[];
    requiredAttributes: Record<string, string[]>;
    status: "published" | "disabled";
  }): Promise<ManagedMcp>;
  listManagedMcps(): Promise<ManagedMcp[]>;
}

export interface AgentSessionStore {
  createAgentSession(input: {
    tokenHash: string;
    clientName: string;
    expiresAt: Date;
    createdAt: Date;
  }): Promise<AgentSession>;
  getAgentSessionByHash(tokenHash: string): Promise<AgentSession | null>;
}

export interface ManagedMcpProxyStore {
  getManagedMcpBySlug(slug: string): Promise<ManagedMcp | null>;
  getManagedSessionByHash(sessionHash: string): Promise<ManagedMcpSession | null>;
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
}

export interface AuthResult {
  user: User;
  session: NjuSession;
  agent: Agent | null;
  principal: Principal;
  context: AuthContext;
}
