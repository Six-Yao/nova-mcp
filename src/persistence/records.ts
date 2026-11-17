import type {
  AgentSessionRef,
  SessionSource,
  SessionStatus,
  UserStatus,
  UserSummary,
} from '../core/api.js';

/**
 * Read models exchanged through the persistence ports.
 *
 * These are deliberately narrower than the database row types in `types.ts`.
 * SQL columns that no application module needs stay inside persistence, so a
 * schema detail does not become part of another module's vocabulary.
 */
export interface UserRecord extends UserSummary {
  status: UserStatus;
}

export interface SessionRecord {
  id: string;
  user_id: string;
  castgc_sealed: string | null;
  source: SessionSource;
  status: SessionStatus;
  cookie_expires_at: Date | null;
  issued_at: Date;
  last_verified_at: Date | null;
  last_error_code: string | null;
  last_error_message: string | null;
  failure_count: number;
}

export interface AgentSessionRecord extends AgentSessionRef {
  user_id: string | null;
}

export interface FoundAgentSession {
  session: AgentSessionRecord;
  user: UserSummary | null;
}

export interface FoundAgentLoginRequest {
  request: { expires_at: Date };
  session: AgentSessionRef;
}

export interface OAuthClientRecord {
  client_id: string;
  client_name: string | null;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: string;
  metadata: Record<string, unknown>;
}

export interface OAuthAuthorizationCodeRecord {
  user_id: string;
  code_challenge: string;
  scopes: string[];
  resource: string | null;
}

export interface OAuthTokenRecord {
  id: string;
  client_id: string;
  scopes: string[];
  resource: string | null;
  expires_at: Date;
}

export interface FoundOAuthToken {
  token: OAuthTokenRecord;
  user: UserSummary;
}

/**
 * Narrow projection produced by people.v_self_* while the transaction is
 * running as the person's opaque child role. These rows are already scoped by
 * the database; callers must not add a target person parameter to a query.
 */
export interface SelfProfileRecord {
  person_id: string;
  username: string;
  display_name: string | null;
  department: string | null;
  status: string;
  updated_at: Date;
}

export interface SelfContactRecord {
  person_id: string;
  email: string | null;
  phone: string | null;
  updated_at: Date;
}

export interface SelfIdentityRecord {
  person_id: string;
  kind: string;
  value: string;
  updated_at: Date;
}

export interface PersonSelfRecord {
  profile: SelfProfileRecord;
  contact: SelfContactRecord | null;
  identity: SelfIdentityRecord[];
}

export interface AgentRecord {
  id: string;
  user_id: string;
  name: string;
  created_at: Date;
  last_seen_at: Date | null;
}

export interface ManagedMcpRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  audience: string;
  upstreamUrl: string;
  allowedScopes: string[];
  requiredAttributes: Record<string, string[]>;
  status: 'published' | 'disabled';
}

export interface ManagedMcpInstallationRecord {
  id: string;
  managed_mcp_id: string;
  user_id: string;
  principal_kind: 'agent' | 'oauth_client';
  principal_id: string;
  scopes: string[];
  installed_at: Date;
  revoked_at: Date | null;
}

export interface ManagedMcpSessionRecord {
  id: string;
  managed_mcp_id: string;
  user_id: string;
  agent_session_id: string | null;
  oauth_client_id: string | null;
  principal_kind: 'agent' | 'oauth_client';
  principal_id: string;
  upstream_session_sealed: string | null;
  expires_at: Date;
}

export interface OAuthClientGrantRecord {
  clientId: string;
  clientName: string | null;
  firstGrantedAt: Date;
  lastUsedAt: Date | null;
}

export interface ManagedMcpInstallationViewRecord extends ManagedMcpInstallationRecord {
  mcpSlug: string;
  mcpName: string;
  mcpDescription: string;
}
