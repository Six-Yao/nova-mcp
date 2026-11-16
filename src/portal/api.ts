/**
 * Public portal boundary.
 *
 * The server mounts `handlePortal`. OAuth reuses only the shared HTML shell,
 * error page and limiter, never portal page renderers or route handlers.
 */
export { escapeHtml, errorPage, layout } from './pages.js';
export { SlidingWindowRateLimiter } from './rateLimit.js';
export { handlePortal } from './http.js';
