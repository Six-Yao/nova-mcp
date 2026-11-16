import type { AgentSessionRef, AuthContext } from '../core/api.js';


/** Per-request tool context. HTTP requests may be anonymous until nju_login. */
export interface ToolContext {
  auth: AuthContext | null;
  agentSession: AgentSessionRef | null;
}
