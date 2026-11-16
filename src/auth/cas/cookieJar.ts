export interface Cookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  hostOnly: boolean;
  secure: boolean;
  httpOnly: boolean;
  /** Epoch milliseconds, or null for a session cookie. */
  expiresAt: number | null;
  createdAt: number;
}

export interface SetCookieOptions {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expiresAt?: number | null;
}

function defaultPath(pathname: string): string {
  if (!pathname.startsWith('/')) return '/';
  const lastSlash = pathname.lastIndexOf('/');
  if (lastSlash <= 0) return '/';
  return pathname.slice(0, lastSlash);
}

function domainMatches(hostname: string, cookie: Cookie): boolean {
  const host = hostname.toLowerCase();
  if (cookie.hostOnly) return host === cookie.domain;
  return host === cookie.domain || host.endsWith(`.${cookie.domain}`);
}

function pathMatches(pathname: string, cookiePath: string): boolean {
  if (pathname === cookiePath) return true;
  if (!pathname.startsWith(cookiePath)) return false;
  return cookiePath.endsWith('/') || pathname.charAt(cookiePath.length) === '/';
}

function parseBooleanAttribute(value: string | undefined): boolean {
  return value !== undefined;
}

/**
 * Minimal RFC 6265 cookie jar. It exists so we control redirects explicitly
 * (fetch's automatic redirect handling would hide the CAS 302 that carries the
 * service ticket) and so imported CASTGC cookies get the exact scope CAS uses.
 */
export class CookieJar {
  private cookies: Cookie[] = [];
  private sequence = 0;

  addFromResponse(headers: Headers, requestUrl: string): void {
    const url = new URL(requestUrl);
    const lines =
      typeof headers.getSetCookie === 'function'
        ? headers.getSetCookie()
        : splitCombinedSetCookie(headers.get('set-cookie'));
    for (const line of lines) this.addSetCookie(line, url);
  }

  addSetCookie(line: string, requestUrl: URL): void {
    const segments = line.split(';');
    const first = segments.shift()?.trim();
    if (!first) return;
    const eq = first.indexOf('=');
    if (eq <= 0) return;

    const name = first.slice(0, eq).trim();
    const value = first.slice(eq + 1).trim();
    if (!isCookieName(name)) return;

    let domain = requestUrl.hostname.toLowerCase();
    let hostOnly = true;
    let path = defaultPath(requestUrl.pathname);
    let secure = false;
    let httpOnly = false;
    let expiresAt: number | null = null;
    let maxAge: number | undefined;

    for (const segment of segments) {
      const index = segment.indexOf('=');
      const key = (index === -1 ? segment : segment.slice(0, index)).trim().toLowerCase();
      const attr = index === -1 ? '' : segment.slice(index + 1).trim();

      switch (key) {
        case 'domain': {
          const candidate = attr.replace(/^\./, '').toLowerCase();
          if (!candidate) break;
          if (requestUrl.hostname.toLowerCase() !== candidate &&
              !requestUrl.hostname.toLowerCase().endsWith(`.${candidate}`)) {
            return;
          }
          domain = candidate;
          hostOnly = false;
          break;
        }
        case 'path':
          if (attr.startsWith('/')) path = attr;
          break;
        case 'secure':
          secure = parseBooleanAttribute(attr);
          break;
        case 'httponly':
          httpOnly = parseBooleanAttribute(attr);
          break;
        case 'max-age': {
          const parsed = Number.parseInt(attr, 10);
          if (Number.isFinite(parsed)) maxAge = parsed;
          break;
        }
        case 'expires': {
          const parsed = Date.parse(attr);
          if (Number.isFinite(parsed)) expiresAt = parsed;
          break;
        }
        default:
          break;
      }
    }

    if (maxAge !== undefined) expiresAt = Date.now() + maxAge * 1000;
    if (secure && requestUrl.protocol !== 'https:') return;

    if (expiresAt !== null && expiresAt <= Date.now()) {
      this.remove(name, domain, path);
      return;
    }

    this.upsert({
      name,
      value,
      domain,
      path,
      hostOnly,
      secure,
      httpOnly,
      expiresAt,
      createdAt: ++this.sequence,
    });
  }

  set(options: SetCookieOptions): void {
    const domain = (options.domain ?? '').toLowerCase();
    if (!domain) throw new Error('Cookie domain is required.');
    this.upsert({
      name: options.name,
      value: options.value,
      domain: domain.replace(/^\./, ''),
      path: options.path ?? '/',
      hostOnly: true,
      secure: options.secure ?? false,
      httpOnly: options.httpOnly ?? true,
      expiresAt: options.expiresAt ?? null,
      createdAt: ++this.sequence,
    });
  }

  get(name: string, url?: string): string | undefined {
    return this.find(name, url)?.value;
  }

  find(name: string, url?: string): Cookie | undefined {
    const now = Date.now();
    const parsed = url ? new URL(url) : undefined;
    const candidates = this.cookies
      .filter((cookie) => cookie.name === name)
      .filter((cookie) => cookie.expiresAt === null || cookie.expiresAt > now)
      .filter((cookie) => (parsed ? this.matches(cookie, parsed) : true))
      .sort((a, b) => b.path.length - a.path.length || b.createdAt - a.createdAt);
    return candidates[0];
  }

  has(name: string, url?: string): boolean {
    return this.find(name, url) !== undefined;
  }

  remove(name: string, domain?: string, path?: string): void {
    this.cookies = this.cookies.filter((cookie) => {
      if (cookie.name !== name) return true;
      if (domain && cookie.domain !== domain.replace(/^\./, '').toLowerCase()) return true;
      if (path && cookie.path !== path) return true;
      return false;
    });
  }

  clear(): void {
    this.cookies = [];
  }

  /** Cookie header value for a request, or undefined when the jar is empty. */
  headerFor(url: string): string | undefined {
    const parsed = new URL(url);
    const now = Date.now();
    const matching = this.cookies
      .filter((cookie) => cookie.expiresAt === null || cookie.expiresAt > now)
      .filter((cookie) => this.matches(cookie, parsed))
      .sort((a, b) => b.path.length - a.path.length || a.createdAt - b.createdAt);
    if (matching.length === 0) return undefined;
    return matching.map((cookie) => `${cookie.name}=${cookie.value}`).join('; ');
  }

  /** Metadata only; never includes cookie values. */
  describe(): Array<{ name: string; domain: string; path: string; expiresAt: number | null }> {
    return this.cookies.map(({ name, domain, path, expiresAt }) => ({ name, domain, path, expiresAt }));
  }

  private matches(cookie: Cookie, url: URL): boolean {
    if (!domainMatches(url.hostname, cookie)) return false;
    if (!pathMatches(url.pathname || '/', cookie.path)) return false;
    if (cookie.secure && url.protocol !== 'https:') return false;
    return true;
  }

  private upsert(cookie: Cookie): void {
    this.cookies = this.cookies.filter(
      (existing) =>
        !(
          existing.name === cookie.name &&
          existing.domain === cookie.domain &&
          existing.path === cookie.path
        ),
    );
    this.cookies.push(cookie);
  }
}

function isCookieName(name: string): boolean {
  return /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name);
}

/**
 * Fallback for runtimes without Headers.getSetCookie(). Expires attributes can
 * contain a comma, so this only splits when the next chunk looks like a cookie
 * name followed by '='.
 */
function splitCombinedSetCookie(value: string | null): string[] {
  if (!value) return [];
  return value.split(/,(?=\s*[!#$%&'*+\-.^_`|~0-9A-Za-z]+\s*=)/);
}
