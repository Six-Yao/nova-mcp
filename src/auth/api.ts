/**
 * Public auth boundary.
 *
 * MCP and portal code may use the session service and its status report. They
 * must not import CAS internals or persistence records.
 */
export { SessionService } from './sessionService.js';
export { createSessionService } from './create.js';
export { KeepaliveScheduler } from './scheduler.js';
export { createSessionLookup } from './sessionState.js';
export type {
  AssertionOutcome,
  ManagedInstallationView,
  ManagedMcpAccess,
  ManagedMcpAssertion,
  ManagedMcpPublicView,
  ManagedMcpTarget,
  ManagedPrincipalKind,
  ManagedPrincipalView,
  ManagedProxySession,
  StatusReport,
} from './types.js';
