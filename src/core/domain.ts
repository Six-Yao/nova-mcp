/**
 * Shared domain vocabulary.
 *
 * These types cross module boundaries. They deliberately contain no SQL row
 * shape, no table name and no persistence timestamp.
 */

export type UserStatus = 'active' | 'disabled';
export type SessionStatus = 'active' | 'expired' | 'invalid' | 'logged_out' | 'superseded';
export type SessionSource = 'password' | 'castgc';

/** Read-only identity fields used at request and authorization boundaries. */
export interface UserSummary {
  id: string;
  username: string | null;
  display_name: string | null;
}

/**
 * The part of an Agent transport session that other modules may see.
 * Hashes, expiry and audit fields stay inside the auth/persistence modules.
 */
export interface AgentSessionRef {
  id: string;
  /** Persistent Agent row, once this transport session has completed login. */
  agent_id: string | null;
  client_name: string | null;
  client_version: string | null;
}

export type AuthMethod = 'agent-session' | 'oauth';

/**
 * Authenticated identity for one MCP request.
 *
 * Nova only has two request credentials: an OAuth access token or an Agent
 * transport session bound by the browser login flow. Everything a managed MCP
 * needs is derived from those two, never from a per-host static token.
 */
export interface AuthContext {
  user: UserSummary;
  /** The MCP transport session that authorized this request, when applicable. */
  agentSession: AgentSessionRef | null;
  method: AuthMethod;
  /** OAuth client that obtained this token, when method is `oauth`. */
  oauthClientId?: string | null;
}
