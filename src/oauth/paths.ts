/** OAuth routes owned by this module. The server only asks whether a path is ours. */
export const oauthPaths = {
  authorize: '/authorize',
  token: '/token',
  register: '/register',
  revoke: '/revoke',
  login: '/oauth/login',
  authorizationServerMetadata: '/.well-known/oauth-authorization-server',
  protectedResourceMetadata: '/.well-known/oauth-protected-resource',
} as const;

export function isOAuthPath(pathname: string): boolean {
  return (
    pathname === oauthPaths.authorize ||
    pathname === oauthPaths.token ||
    pathname === oauthPaths.register ||
    pathname === oauthPaths.revoke ||
    pathname === oauthPaths.login ||
    pathname === oauthPaths.authorizationServerMetadata ||
    pathname === oauthPaths.protectedResourceMetadata ||
    pathname.startsWith(`${oauthPaths.protectedResourceMetadata}/`)
  );
}
