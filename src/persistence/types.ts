import type { SessionSource, SessionStatus, UserStatus, UserSummary } from '../core/api.js';

export interface UserRow extends UserSummary {
  id: string;
  username: string | null;
  display_name: string | null;
  identity: Record<string, string | string[]>;
  identity_fetched_at: Date | null;
  status: UserStatus;
  created_at: Date;
  updated_at: Date;
  last_seen_at: Date | null;
}

export interface SessionRow {
  id: string;
  user_id: string;
  castgc_sealed: string | null;
  castgc_fingerprint: string;
  source: SessionSource;
  status: SessionStatus;
  cookie_expires_at: Date | null;
  issued_at: Date;
  last_verified_at: Date | null;
  last_used_at: Date | null;
  last_error_code: string | null;
  last_error_message: string | null;
  next_check_at: Date | null;
  failure_count: number;
  backoff_until: Date | null;
  lease_owner: string | null;
  lease_until: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface AgentRow {
  id: string;
  user_id: string;
  name: string;
  created_at: Date;
  last_seen_at: Date | null;
  revoked_at: Date | null;
}

export interface AgentSessionRow {
  id: string;
  session_hash: Buffer;
  user_id: string | null;
  agent_id: string | null;
  client_name: string | null;
  client_version: string | null;
  user_agent: string | null;
  ip_hash: string | null;
  created_at: Date;
  last_seen_at: Date;
  expires_at: Date;
  logged_out_at: Date | null;
  revoked_at: Date | null;
}

export interface EventRow {
  id: string;
  user_id: string | null;
  agent_id: string | null;
  agent_session_id: string | null;
  session_id: string | null;
  event_type: string;
  outcome: 'ok' | 'error' | 'info';
  ip_hash: string | null;
  user_agent: string | null;
  detail: Record<string, unknown>;
  occurred_at: Date;
}

export interface AgentLoginRequestRow {
  id: string;
  state_hash: Buffer;
  agent_session_id: string;
  created_at: Date;
  expires_at: Date;
  consumed_at: Date | null;
  ip_hash: string | null;
  user_agent: string | null;
}

export interface FoundAgentSession {
  session: AgentSessionRow;
  user: UserSummary | null;
}

/** Only the fields the login page and callback need. */
export interface AgentLoginSessionSummary {
  id: string;
  client_name: string | null;
  client_version: string | null;
}

export interface FoundAgentLoginRequest {
  request: { expires_at: Date };
  session: AgentLoginSessionSummary;
}

export interface NewSessionInput {
  id: string;
  userId: string;
  castgcSealed: string;
  castgcFingerprint: string;
  cookieExpiresAt: Date | null;
  nextCheckAt: Date;
}

export interface NewAgentSessionInput {
  userId: string | null;
  sessionHash: Buffer;
  clientName: string | null;
  clientVersion: string | null;
  userAgent: string | null;
  ipHash: string | null;
  expiresAt: Date;
}

export interface NewAgentLoginRequestInput {
  agentSessionId: string;
  stateHash: Buffer;
  expiresAt: Date;
  ipHash: string | null;
  userAgent: string | null;
}

export type OAuthTokenType = 'access' | 'refresh';

export interface OAuthClientRow {
  client_id: string;
  client_name: string | null;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: string;
  metadata: Record<string, unknown>;
  created_at: Date;
  last_used_at: Date | null;
}

export interface OAuthAuthorizationCodeRow {
  id: string;
  code_hash: Buffer;
  client_id: string;
  user_id: string;
  redirect_uri: string;
  code_challenge: string;
  scopes: string[];
  resource: string | null;
  created_at: Date;
  expires_at: Date;
  consumed_at: Date | null;
}

export interface OAuthTokenRow {
  id: string;
  token_hash: Buffer;
  token_type: OAuthTokenType;
  client_id: string;
  user_id: string;
  scopes: string[];
  resource: string | null;
  created_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
  last_used_at: Date | null;
}

export interface FoundOAuthToken {
  token: OAuthTokenRow;
  user: UserSummary;
}

export interface NewOAuthClientInput {
  clientId: string;
  clientName: string | null;
  redirectUris: string[];
  grantTypes: string[];
  responseTypes: string[];
  tokenEndpointAuthMethod: 'none';
  metadata: Record<string, unknown>;
}

export interface NewOAuthAuthorizationCodeInput {
  codeHash: Buffer;
  clientId: string;
  userId: string;
  redirectUri: string;
  codeChallenge: string;
  scopes: string[];
  resource: string | null;
  expiresAt: Date;
}

export interface NewOAuthTokenInput {
  tokenHash: Buffer;
  tokenType: OAuthTokenType;
  clientId: string;
  userId: string;
  scopes: string[];
  resource: string | null;
  expiresAt: Date;
}

export interface EventInput {
  userId?: string | null;
  agentSessionId?: string | null;
  sessionId?: string | null;
  eventType: string;
  outcome?: 'ok' | 'error' | 'info';
  ipHash?: string | null;
  userAgent?: string | null;
  detail?: Record<string, unknown>;
}

export interface ManagedMcpRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  audience: string;
  upstream_url: string;
  allowed_scopes: string[];
  required_attributes: Record<string, string[]>;
  status: 'published' | 'disabled';
  created_at: Date;
  updated_at: Date;
}

export interface ManagedMcpInstallationRow {
  id: string;
  managed_mcp_id: string;
  user_id: string;
  principal_kind: 'agent' | 'oauth_client';
  principal_id: string;
  scopes: string[];
  installed_at: Date;
  revoked_at: Date | null;
}

export interface ManagedMcpSessionRow {
  id: string;
  token_hash: Buffer;
  managed_mcp_id: string;
  user_id: string;
  agent_session_id: string | null;
  oauth_client_id: string | null;
  principal_kind: 'agent' | 'oauth_client';
  principal_id: string;
  upstream_session_sealed: string | null;
  created_at: Date;
  last_used_at: Date;
  expires_at: Date;
}

export interface NewManagedMcpInput {
  slug: string;
  name: string;
  description: string;
  audience: string;
  upstreamUrl: string;
  allowedScopes: string[];
  requiredAttributes: Record<string, string[]>;
  status: 'published' | 'disabled';
}

export interface NewManagedMcpInstallationInput {
  managedMcpId: string;
  userId: string;
  principalKind: 'agent' | 'oauth_client';
  principalId: string;
  scopes: string[];
}

export interface NewManagedMcpSessionInput {
  id: string;
  tokenHash: Buffer;
  managedMcpId: string;
  userId: string;
  agentSessionId: string | null;
  oauthClientId: string | null;
  principalKind: 'agent' | 'oauth_client';
  principalId: string;
  upstreamSessionSealed: string | null;
  expiresAt: Date;
}

export interface OAuthClientGrantRow {
  client_id: string;
  client_name: string | null;
  first_granted_at: Date;
  last_used_at: Date | null;
}
