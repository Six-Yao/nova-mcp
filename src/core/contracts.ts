/**
 * Small cross-module contracts.
 *
 * They exist so `auth` and `oauth` never import each other. The composition
 * root injects the concrete implementations.
 */

/** Read-only question the OAuth module needs to ask about an NJU session. */
export interface SessionLookup {
  hasActiveSession(userId: string): Promise<boolean>;
}

/** The only OAuth administration the auth module needs. */
export interface OAuthGrantAdmin {
  countGrants(userId: string): Promise<number>;
  revokeForUser(userId: string): Promise<number>;
}

export interface BrowserLoginMeta {
  ipHash?: string | null;
  userAgent?: string | null;
}

/**
 * Browser-password login used by the OAuth authorization page.
 * `SessionService` satisfies this structurally; the OAuth module only needs
 * the resulting user id.
 */
export interface BrowserLogin {
  ipHash(ip: string): string;
  login(
    username: string,
    password: string,
    meta?: BrowserLoginMeta,
  ): Promise<{ user: { id: string } }>;
}
