/**
 * Public surface of the shared kernel.
 *
 * Other modules may import from this file only. `core` must not import any
 * application module (persistence, auth, oauth, portal, mcp, server).
 *
 * Keep this list capability-oriented: only domain vocabulary, configuration,
 * transport primitives and crypto capabilities that another module actually
 * consumes belong here.
 */
export type {
  AgentSessionRef,
  AuthContext,
  SessionSource,
  SessionStatus,
  UserStatus,
  UserSummary,
} from './domain.js';
export type {
  BrowserLogin,
  OAuthGrantAdmin,
  SessionLookup,
} from './contracts.js';
export { describeConfig, isLoopbackHost, loadConfig, loadDatabaseConfig } from './config.js';
export type { AppConfig, DatabaseConfig } from './config.js';
export { NovaError, isNovaError, toPublicError } from './errors.js';
export { Logger } from './logger.js';
export { TokenManager } from './token.js';
export {
  BodyTooLargeError,
  UnsupportedMediaTypeError,
  clearCookie,
  clientIp,
  headerValue,
  readCookie,
  readForm,
  readBody,
  readJsonBody,
  redirect,
  sendHtml,
  sendJson,
  setBaseHeaders,
  setCookie,
} from './http.js';
export { AesGcmSecretBox, castgcAad } from './crypto/secretBox.js';
export type { SecretBox } from './crypto/secretBox.js';
export { AssertionSigner } from './crypto/assertion.js';
export { fingerprint } from './crypto/fingerprint.js';
export { PORTAL_COOKIE, SignedCookieCodec } from './crypto/portalCookie.js';
