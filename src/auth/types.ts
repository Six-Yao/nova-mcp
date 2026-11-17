import type { AgentSessionRef, SessionSource, SessionStatus, UserSummary } from '../core/api.js';

export interface UserView {
  id: string;
  username: string | null;
  displayName: string | null;
}

export interface SessionView {
  status: SessionStatus;
  source: SessionSource;
  issuedAt: string;
  lastVerifiedAt: string | null;
  cookieExpiresAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
}

export interface McpConfigView {
  url: string;
  json: string;
}

export interface StatusReport {
  user: UserView;
  session: SessionView | null;
  agentSessionCount: number;
  oauthGrantCount: number;
  mcp: McpConfigView | null;
}

export interface LoginOutcome {
  user: UserView;
  session: SessionView;
  mcp: McpConfigView | null;
}

export interface VerifyOutcome {
  valid: boolean;
  user: UserView;
  session: SessionView;
  loginUrl: string | null;
}

export interface WhoamiOutcome {
  user: UserView;
  identity: Record<string, string | string[]>;
}

export interface AssertionOutcome {
  assertion: string;
  expiresAt: string;
  keyId: string;
  audience: string;
  scopes: string[];
}

export interface AgentLoginStart {
  url: string;
  expiresAt: string;
  clientName: string | null;
}

export interface AgentLoginLookup {
  agentSessionId: string;
  clientName: string | null;
  clientVersion: string | null;
  expiresAt: string;
}

export interface AgentLoginPageInfo {
  clientName: string | null;
  clientVersion: string | null;
  expiresAt: string;
}

export interface AgentLoginResult {
  user: UserView;
  session: SessionView;
  agentSessionId: string;
}

export interface LogoutOutcome {
  loggedOut: boolean;
  casNotified: boolean;
  clearedAgentSessions: number;
  revokedOAuthGrants: number;
}

export function toAgentSessionRef(session: {
  id: string;
  agent_id: string | null;
  client_name: string | null;
  client_version: string | null;
}): AgentSessionRef {
  return {
    id: session.id,
    agent_id: session.agent_id,
    client_name: session.client_name,
    client_version: session.client_version,
  };
}

export function toUserView(user: UserSummary): UserView {
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
  };
}

interface SessionViewSource {
  status: SessionStatus;
  source: SessionSource;
  issued_at: Date;
  last_verified_at: Date | null;
  cookie_expires_at: Date | null;
  last_error_code: string | null;
  last_error_message: string | null;
}

export function toSessionView(session: SessionViewSource): SessionView {
  return {
    status: session.status,
    source: session.source,
    issuedAt: session.issued_at.toISOString(),
    lastVerifiedAt: session.last_verified_at?.toISOString() ?? null,
    cookieExpiresAt: session.cookie_expires_at?.toISOString() ?? null,
    lastErrorCode: session.last_error_code,
    lastErrorMessage: session.last_error_message,
  };
}

export interface TickResult {
  claimed: number;
  verified: number;
  invalid: number;
  retried: number;
}

export type ManagedPrincipalKind = 'agent' | 'oauth_client';

/** A stable authorization principal: one persistent Agent or one OAuth client. */
export interface ManagedPrincipalView {
  kind: ManagedPrincipalKind;
  id: string;
  name: string;
  detail: string | null;
  lastSeenAt: string | null;
}

export interface ManagedMcpPublicView {
  id: string;
  slug: string;
  name: string;
  description: string;
  audience: string;
  allowedScopes: string[];
  requiredAttributes: Record<string, string[]>;
}

export interface ManagedMcpTarget extends ManagedMcpPublicView {
  upstreamUrl: string;
  status: 'published' | 'disabled';
}

export interface ManagedInstallationView {
  managedMcpId: string;
  slug: string;
  name: string;
  description: string;
  principalKind: ManagedPrincipalKind;
  principalId: string;
  scopes: string[];
  installedAt: string;
}

export interface ManagedMcpAccess {
  target: ManagedMcpTarget;
  principalKind: ManagedPrincipalKind;
  principalId: string;
  scopes: string[];
  installationId: string;
}

export interface ManagedMcpAssertion {
  assertion: string;
  expiresAt: string;
  keyId: string;
  audience: string;
  scopes: string[];
  agentId: string;
  managedMcpId: string;
}

export interface ManagedProxySession {
  raw: string | null;
  upstreamSessionId: string | null;
}
