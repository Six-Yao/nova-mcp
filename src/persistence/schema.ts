/** Schema-qualified relations. They are tables today; future views can be added
 * here because the query builders only need a relation name. User input never
 * reaches these values.
 */
export const TABLES = {
  users: 'nova.users',
  agents: 'nova.agents',
  sessions: 'nova.nju_sessions',
  agentSessions: 'nova.agent_sessions',
  agentLoginRequests: 'nova.agent_login_requests',
  oauthClients: 'nova.oauth_clients',
  oauthAuthorizationCodes: 'nova.oauth_authorization_codes',
  oauthTokens: 'nova.oauth_tokens',
  events: 'nova.events',
  managedMcps: 'nova.managed_mcps',
  managedMcpInstallations: 'nova.managed_mcp_installations',
  managedMcpSessions: 'nova.managed_mcp_sessions',
} as const;

export type TableName = (typeof TABLES)[keyof typeof TABLES];
