export type UserId = string;
export type AgentId = string;
export type ManagedMcpId = string;
export type InstallationId = string;
export type PrincipalKind = "agent" | "oauth_client";
export const BROWSER_SCOPE = "nova-browser:interact";
export const BROWSER_LOGIN_HANDOFF_TOOL = "nova_browser_login_handoff";

export type BrowserLoginStatus = "completed" | "requires_human";

export interface BrowserLoginMarker {
  version: 1;
  sessionId: string;
  serviceUrl: string;
  origin: string;
}

export interface BrowserLoginOutcome {
  status: BrowserLoginStatus;
  reason?: string;
}

export const FILE_DELIVERY_SCOPE = "nova-file:deliver";
export const FILE_TOKEN_AUDIENCE = "nova-file";

export interface NjuIdentity {
  [attribute: string]: string[];
}

export interface User {
  id: UserId;
  njuSub: string;
  identity: NjuIdentity;
  createdAt: Date;
  updatedAt: Date;
}

export type NjuSessionStatus = "active" | "superseded" | "expired";

export interface NjuSession {
  id: string;
  userId: UserId;
  status: NjuSessionStatus;
  authTime: Date;
  lastCheckedAt: Date;
  createdAt: Date;
}

export interface StoredNjuSession extends NjuSession {
  castgcEnvelope: string;
}

export interface Agent {
  id: AgentId;
  userId: UserId;
  clientName: string;
  createdAt: Date;
}

export interface AgentSession {
  id: string;
  tokenHash: string;
  userId: UserId | null;
  agentId: AgentId | null;
  clientName: string;
  createdAt: Date;
  lastSeenAt: Date | null;
  expiresAt: Date;
  revokedAt: Date | null;
}

export interface Principal {
  kind: PrincipalKind;
  id: string;
}

export interface AuthContext {
  user: User;
  njuSession: NjuSession;
  principal: Principal;
  agentId: AgentId | null;
  agentSessionId: string | null;
  scopes: string[];
}

export interface ManagedMcp {
  id: ManagedMcpId;
  slug: string;
  name: string;
  audience: string;
  upstreamUrl: string;
  description: string;
  allowedScopes: string[];
  requiredAttributes: NjuIdentity;
  status: "published" | "disabled";
  createdAt: Date;
  updatedAt: Date;
}

export interface ManagedMcpInstallation {
  id: InstallationId;
  userId: UserId;
  principalKind: PrincipalKind;
  principalId: string;
  managedMcpId: ManagedMcpId;
  scopes: string[];
  createdAt: Date;
  revokedAt: Date | null;
}

export interface ManagedMcpSession {
  sessionHash: string;
  managedMcpId: ManagedMcpId;
  installationId: InstallationId;
  userId: UserId;
  principalKind: PrincipalKind;
  principalId: string;
  upstreamSessionEnvelope: string;
  createdAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
}

export interface OAuthClient {
  clientId: string;
  clientSecretHash: string | null;
  clientName: string;
  redirectUris: string[];
  grantTypes: string[];
  tokenEndpointAuthMethod: "none" | "client_secret_basic" | "client_secret_post";
  createdAt: Date;
  updatedAt: Date;
}

export interface OAuthClientLabel {
  userId: UserId;
  clientId: string;
  deviceLabel: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface OAuthClientGrantView {
  clientId: string;
  clientName: string;
  deviceLabel: string;
}

export interface OAuthAuthorizationCode {
  codeHash: string;
  clientId: string;
  userId: UserId;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  scope: string[];
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
}

export type OAuthTokenKind = "access" | "refresh";

export interface OAuthTokenRecord {
  id: string;
  tokenHash: string;
  kind: OAuthTokenKind;
  clientId: string;
  userId: UserId;
  scope: string[];
  familyId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedBy: string | null;
  createdAt: Date;
}

export interface OAuthTokenPair {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
  scope: string[];
}

export interface IdentityAssertion {
  assertion: string;
  expiresAt: Date;
  audience: string;
  scopes: string[];
  keyId: string;
}

export interface DataResourceDescriptor {
  namespace: string;
  resource: string;
  schema: string;
  version: number;
  scope: string;
  params: string[];
  description: string;
  dataExample: unknown;
  schemaFields: readonly DataSchemaField[];
}

export interface DataSchemaField {
  path: string;
  type: string;
  description: string;
}

export interface DataEnvelope<T = unknown> {
  schema: string;
  version: number;
  resource: string;
  retrievedAt: string;
  data: T;
}

export interface PortalSession {
  userId: UserId;
  issuedAt: Date;
  expiresAt: Date;
}

export interface AuditEvent {
  userId: string | null;
  principalKind: PrincipalKind | null;
  principalId: string | null;
  event: string;
  managedMcpId: string | null;
  namespace: string | null;
  resource: string | null;
  status: "ok" | "error";
  durationMs: number;
  sizeBytes: number | null;
  errorCode: string | null;
  createdAt: Date;
}

export type BoxConnectionStatus = "connected" | "failed";

export interface BoxConnection {
  userId: UserId;
  status: BoxConnectionStatus;
  repoId: string | null;
  tokenEnvelope: string | null;
  connectedAt: Date | null;
  lastAttemptAt: Date;
  lastErrorCode: string | null;
  updatedAt: Date;
}

export type BoxConnectionState = "connected" | "failed" | "disconnected";

export type FileDeliveryCleanupStatus = "active" | "pending" | "done";

export interface FileDelivery {
  id: string;
  userId: UserId;
  principal: Principal;
  managedMcpId: ManagedMcpId;
  installationId: InstallationId;
  filename: string;
  boxPath: string;
  createdAt: Date;
  expiresAt: Date;
  cleanupStatus: FileDeliveryCleanupStatus;
  cleanupAttempts: number;
  cleanupErrorCode: string | null;
  deletedAt: Date | null;
  updatedAt: Date;
}
