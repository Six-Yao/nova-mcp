/**
 * Public OAuth boundary.
 *
 * The server module mounts the Express sub-app and asks whether a path belongs
 * to OAuth. No other module imports OAuth internals.
 */
export { OAuthService } from './service.js';
export { NovaOAuthProvider } from './provider.js';
export { createOAuthApp } from './app.js';
export { isOAuthPath } from './paths.js';
