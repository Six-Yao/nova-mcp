/**
 * Public MCP delivery boundary.
 *
 * The server module mounts `handleMcp`; tool implementations and transport
 * details stay inside this module.
 */
export { handleMcp } from './http.js';
export type { McpRequestContext } from './http.js';
