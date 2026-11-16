import { NovaError, type Logger } from '../../core/api.js';
import { CookieJar } from './cookieJar.js';
import {
  decodeEntities,
  extractCasMessage,
  extractRedirect,
  extractTicket,
  hasLoginForm,
  parseAttributes,
  parseLoginPage,
  stripTags,
} from './html.js';
import { encryptCasPassword } from './password.js';
import { solveSliderCaptcha } from './slider.js';
import type {
  CasIdentity,
  CasLoginResult,
  CasLogoutResult,
  CasTicketValidation,
  CasValidation,
} from './types.js';

const CAS_CONTEXT = '/authserver';
const MAX_BODY_BYTES = 512 * 1024;
const MAX_REDIRECTS = 3;

export interface CasClientOptions {
  baseUrl: string;
  service: string;
  dllt?: 'mobileLogin' | 'generalLogin';
  timeoutMs: number;
  userAgent: string;
  fetchImpl?: typeof fetch;
  logger?: Logger;
}

export interface CasLoginInput {
  username: string;
  password: string;
  captcha?: string;
  service?: string;
  dllt?: 'mobileLogin' | 'generalLogin';
}

interface FollowResult {
  response: Response;
  url: URL;
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/** CAS/proxy statuses that mean "try later", not "the credential is invalid". */
function isTransientStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function transientStatusError(operation: string, status: number): NovaError {
  return new NovaError('CAS_UNREACHABLE', `CAS ${operation} returned HTTP ${status}.`, {
    retryable: true,
    details: { httpStatus: status },
  });
}

function isCasPath(url: URL): boolean {
  return url.pathname === CAS_CONTEXT || url.pathname.startsWith(`${CAS_CONTEXT}/`);
}

/**
 * Server-side NJU CAS client. Every request uses `redirect: "manual"` so the
 * caller can observe the 302 that carries `Set-Cookie: CASTGC` and the service
 * ticket; automatic redirect following would erase both.
 */
export class NjuCasClient {
  readonly baseUrl: string;
  readonly defaultService: string;
  readonly dllt: 'mobileLogin' | 'generalLogin';
  private readonly timeoutMs: number;
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  private readonly logger?: Logger;

  constructor(options: CasClientOptions) {
    const base = new URL(options.baseUrl);
    if (base.pathname !== '/' || base.search || base.hash) {
      throw new NovaError('CONFIG_INVALID', 'CAS base URL must be an origin without a path.');
    }
    this.baseUrl = base.origin;
    this.defaultService = options.service;
    this.dllt = options.dllt ?? 'mobileLogin';
    this.timeoutMs = options.timeoutMs;
    this.userAgent = options.userAgent;
    this.fetchImpl = options.fetchImpl ?? fetch;
    if (options.logger) this.logger = options.logger;
  }

  loginUrl(service = this.defaultService): URL {
    const url = new URL(`${CAS_CONTEXT}/login`, this.baseUrl);
    url.searchParams.set('service', service);
    return url;
  }

  async login(input: CasLoginInput): Promise<CasLoginResult> {
    const service = input.service ?? this.defaultService;
    const loginPageUrl = this.loginUrl(service);
    const jar = new CookieJar();
    const followed = await this.getFollowingRedirects(loginPageUrl, jar);
    const pageUrl = followed.url;

    const preTicket = extractTicket(pageUrl.href);
    if (isRedirect(followed.response.status) && preTicket) {
      const castgc = jar.get('CASTGC', pageUrl.href);
      if (castgc) {
        return {
          castgc,
          cookieExpiresAt: this.cookieExpiry(jar, pageUrl.href),
          ticket: preTicket,
          redirectUrl: pageUrl.href,
          service,
        };
      }
    }

    if (followed.response.status >= 500) {
      await followed.response.body?.cancel().catch(() => undefined);
      throw new NovaError('CAS_UNREACHABLE', `CAS login page returned HTTP ${followed.response.status}.`, {
        retryable: true,
        details: { httpStatus: followed.response.status },
      });
    }
    if (followed.response.status !== 200) {
      await followed.response.body?.cancel().catch(() => undefined);
      throw new NovaError(
        'CAS_PROTOCOL_ERROR',
        `Unexpected HTTP ${followed.response.status} while fetching the CAS login page.`,
        { details: { httpStatus: followed.response.status } },
      );
    }

    const html = await this.readBody(followed.response);
    const page = parseLoginPage(html, pageUrl.href);
    if (!page.hasPasswordForm) {
      throw new NovaError(
        'CAS_SERVICE_REJECTED',
        page.message ?? '南京大学 CAS 没有返回密码表单，请管理员检查 NOVA_CAS_SERVICE。',
        { details: { httpStatus: 200, ...(page.message ? { casMessage: page.message } : {}) } },
      );
    }
    if (!page.salt) {
      throw new NovaError('CAS_PROTOCOL_ERROR', 'The CAS login page did not expose pwdEncryptSalt.');
    }
    if (Buffer.byteLength(page.salt, 'utf8') !== 16) {
      throw new NovaError('CAS_PROTOCOL_ERROR', 'The CAS login page exposed an invalid pwdEncryptSalt.');
    }
    if (!page.execution) {
      throw new NovaError('CAS_PROTOCOL_ERROR', 'The CAS login page did not expose an execution token.');
    }

    const fields: Record<string, string> = { ...page.fields };
    delete fields.passwordText;
    delete fields.rememberMe;
    delete fields.captcha;
    if (input.captcha) fields.captcha = input.captcha;

    fields.username = input.username;
    fields.password = encryptCasPassword(input.password, page.salt);
    fields._eventId = 'submit';
    fields.cllt = 'userNameLogin';
    fields.dllt = input.dllt ?? this.dllt;
    fields.lt = fields.lt ?? '';
    fields.execution = page.execution;

    // Never transmit the plaintext password in a second form field. Only
    // password-like field names are considered: a username can legitimately
    // equal the password, and deleting it would silently break the login.
    for (const [name, value] of Object.entries(fields)) {
      if (name === 'password') continue;
      if (/^(?:passwordText|plainPassword|passwordPlain|pwdPlain|password_plain)$/i.test(name)) {
        delete fields[name];
        continue;
      }
      if (/(?:password|passwd|pwd)/i.test(name) && value === input.password) delete fields[name];
    }

    // NJU's web login uses a slider challenge. The reference implementation
    // solves it automatically before submitting the password, so users get a
    // single, familiar login form instead of a two-step browser hand-off.
    if (page.captchaSwitch && page.captchaSwitch !== '0') {
      await solveSliderCaptcha(jar, {
        baseUrl: this.baseUrl,
        userAgent: this.userAgent,
        timeoutMs: this.timeoutMs,
        ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
        ...(this.logger ? { logger: this.logger } : {}),
      });
    }

    const action = new URL(page.action, pageUrl);
    if (action.origin !== new URL(this.baseUrl).origin) {
      throw new NovaError('CAS_PROTOCOL_ERROR', 'The CAS login form posts to an unexpected origin.');
    }
    if (!action.searchParams.has('service')) action.searchParams.set('service', service);

    const body = new URLSearchParams(fields).toString();
    const response = await this.request(action, {
      method: 'POST',
      body,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept:
          'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'cache-control': 'no-cache',
        origin: this.baseUrl,
        referer: pageUrl.href,
      },
    }, jar);
    jar.addFromResponse(response.headers, action.href);

    const responseBody = await this.readBody(response);
    const location = this.resolveLocation(response.headers.get('location'), action);
    const castgc = jar.get('CASTGC', action.href);
    const casMessage = extractCasMessage(responseBody);

    if (isTransientStatus(response.status)) {
      throw transientStatusError('login', response.status);
    }

    if (castgc && (isRedirect(response.status) || response.status === 200)) {
      const ticket =
        extractTicket(location) ?? extractTicket(extractRedirect(responseBody, action.href));
      // A password form with no ticket means the sign-in did not complete, even
      // if CAS set a cookie (for example a stale/partial session). A valid
      // service ticket is the stronger success signal and takes precedence.
      if (!ticket && hasLoginForm(responseBody)) {
        throw new NovaError(
          'CAS_LOGIN_REJECTED',
          casMessage ?? '南京大学 CAS 未完成登录，请检查学号、密码或账号状态后重试。',
          { details: { httpStatus: response.status, ...(casMessage ? { casMessage } : {}) } },
        );
      }
      return {
        castgc,
        cookieExpiresAt: this.cookieExpiry(jar, action.href),
        ...(ticket ? { ticket } : {}),
        ...(location ? { redirectUrl: location } : {}),
        service,
      };
    }

    throw new NovaError(
      'CAS_LOGIN_REJECTED',
      casMessage ?? '南京大学 CAS 未完成登录，请检查学号、密码或账号状态后重试。',
      { details: { httpStatus: response.status, ...(casMessage ? { casMessage } : {}) } },
    );
  }

  async validateCastgc(castgc: string, service = this.defaultService): Promise<CasValidation> {
    const loginUrl = this.loginUrl(service);
    const jar = new CookieJar();
    jar.set({
      name: 'CASTGC',
      value: castgc,
      domain: new URL(this.baseUrl).hostname,
      path: CAS_CONTEXT,
      secure: new URL(this.baseUrl).protocol === 'https:',
      httpOnly: true,
      expiresAt: null,
    });

    const response = await this.request(loginUrl, { method: 'GET', headers: { 'cache-control': 'no-cache' } }, jar);
    jar.addFromResponse(response.headers, loginUrl.href);
    const cleared = !jar.has('CASTGC', loginUrl.href);
    const location = this.resolveLocation(response.headers.get('location'), loginUrl);

    if (isRedirect(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      const ticket = extractTicket(location);
      if (ticket) {
        return {
          status: 'valid',
          httpStatus: response.status,
          ticket,
          location: location ?? '',
          service,
        };
      }
      if (location && new URL(location).pathname.startsWith(`${CAS_CONTEXT}/login`)) {
        return {
          status: 'invalid',
          httpStatus: response.status,
          reason: 'redirect_loop',
          message: 'CAS redirected back to the login page instead of issuing a service ticket.',
          cleared,
        };
      }
      return {
        status: 'unknown',
        httpStatus: response.status,
        reason: 'redirect_without_ticket',
        message: location
          ? `CAS redirected without a ticket to ${new URL(location).origin}${new URL(location).pathname}.`
          : 'CAS redirected without a Location header.',
      };
    }

    if (isTransientStatus(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      throw transientStatusError('CASTGC validation', response.status);
    }

    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => undefined);
      return {
        status: 'invalid',
        httpStatus: response.status,
        reason: 'http_error',
        message: `CAS rejected the CASTGC with HTTP ${response.status}.`,
        cleared,
      };
    }

    const html = await this.readBody(response);
    const casMessage = extractCasMessage(html);
    if (response.status === 200) {
      // Some CAS deployments complete the flow with an HTML page that performs
      // a client-side redirect instead of a 302. The ticket is just as valid,
      // and must be extracted before the login-form check below.
      const redirect = extractRedirect(html, loginUrl.href);
      const ticket = extractTicket(redirect);
      if (ticket) {
        return {
          status: 'valid',
          httpStatus: response.status,
          ticket,
          location: redirect ?? '',
          service,
        };
      }
    }
    if (response.status === 200 && hasLoginForm(html)) {
      return {
        status: 'invalid',
        httpStatus: response.status,
        reason: cleared ? 'cookie_cleared' : 'login_form',
        message: casMessage ?? 'CAS replaced the CASTGC with the login page, so the session is no longer valid.',
        cleared,
      };
    }

    if (response.status === 200) {
      return {
        status: 'invalid',
        httpStatus: response.status,
        reason: 'unexpected_page',
        message: casMessage ?? 'CAS returned a page without a ticket or a password form.',
        cleared,
      };
    }

    return {
      status: 'unknown',
      httpStatus: response.status,
      reason: 'unexpected_response',
      message: `CAS validation returned an unexpected HTTP ${response.status} response.`,
    };
  }

  async issueServiceTicket(castgc: string, service: string): Promise<string> {
    const validation = await this.validateCastgc(castgc, service);
    if (validation.status === 'valid') return validation.ticket;

    if (validation.status === 'invalid') {
      throw new NovaError('CAS_CASTGC_INVALID', 'The stored CAS session is no longer valid.', {
        details: {
          reason: validation.reason,
          httpStatus: validation.httpStatus,
          cleared: validation.cleared,
        },
      });
    }
    throw new NovaError('CAS_PROTOCOL_ERROR', validation.message, {
      retryable: true,
      details: { reason: validation.reason, httpStatus: validation.httpStatus },
    });
  }

  async validateTicket(ticket: string, service: string): Promise<CasTicketValidation> {
    const url = new URL(`${CAS_CONTEXT}/p3/serviceValidate`, this.baseUrl);
    url.searchParams.set('service', service);
    url.searchParams.set('ticket', ticket);

    const response = await this.request(url, {
      method: 'GET',
      headers: { accept: 'application/xml,text/xml;q=0.9,*/*;q=0.1' },
    });
    if (isTransientStatus(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      throw transientStatusError('ticket validation', response.status);
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      throw new NovaError(
        'CAS_PROTOCOL_ERROR',
        `CAS ticket validation returned HTTP ${response.status}.`,
        { details: { httpStatus: response.status } },
      );
    }

    const xml = await this.readBody(response);
    return parseTicketResponse(xml);
  }

  /**
   * Validate a CASTGC and then validate the resulting service ticket to recover
   * the unified-identity principal and released attributes.
   */
  async identify(castgc: string, service = this.defaultService): Promise<CasIdentity | undefined> {
    const validation = await this.validateCastgc(castgc, service);
    if (validation.status !== 'valid') return undefined;
    const ticketResult = await this.validateTicket(validation.ticket, service);
    if (ticketResult.status !== 'valid') return undefined;
    return { username: ticketResult.username, attributes: ticketResult.attributes };
  }

  async logout(castgc: string, service?: string): Promise<CasLogoutResult> {
    const url = new URL(`${CAS_CONTEXT}/logout`, this.baseUrl);
    if (service) url.searchParams.set('service', service);
    const jar = new CookieJar();
    jar.set({
      name: 'CASTGC',
      value: castgc,
      domain: new URL(this.baseUrl).hostname,
      path: CAS_CONTEXT,
      secure: new URL(this.baseUrl).protocol === 'https:',
      httpOnly: true,
      expiresAt: null,
    });
    const response = await this.request(url, { method: 'GET', headers: { 'cache-control': 'no-cache' } }, jar);
    jar.addFromResponse(response.headers, url.href);
    const location = this.resolveLocation(response.headers.get('location'), url);
    await response.body?.cancel().catch(() => undefined);

    if (isTransientStatus(response.status)) {
      throw transientStatusError('logout', response.status);
    }
    if (response.status !== 200 && response.status !== 204 && !isRedirect(response.status)) {
      throw new NovaError('CAS_PROTOCOL_ERROR', `CAS logout returned HTTP ${response.status}.`, {
        details: { httpStatus: response.status },
      });
    }

    return { httpStatus: response.status, ...(location ? { location } : {}) };
  }

  private async getFollowingRedirects(start: URL, jar: CookieJar): Promise<FollowResult> {
    let current = start;
    let response: Response | undefined;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      response = await this.request(current, { method: 'GET', headers: { 'cache-control': 'no-cache' } }, jar);
      jar.addFromResponse(response.headers, current.href);
      if (!isRedirect(response.status)) return { response, url: current };

      const location = this.resolveLocation(response.headers.get('location'), current);
      if (!location) return { response, url: current };
      const next = new URL(location);
      if (next.origin !== new URL(this.baseUrl).origin || !isCasPath(next) || extractTicket(next.href)) {
        return { response, url: current };
      }
      await response.body?.cancel();
      current = next;
    }
    await response?.body?.cancel().catch(() => undefined);
    throw new NovaError('CAS_PROTOCOL_ERROR', 'Too many redirects while loading the CAS login page.');
  }

  private cookieExpiry(jar: CookieJar, url: string): Date | null {
    const cookie = jar.find('CASTGC', url);
    return cookie?.expiresAt ? new Date(cookie.expiresAt) : null;
  }

  private async request(url: URL, init: RequestInit = {}, jar?: CookieJar): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('user-agent', this.userAgent);
    headers.set('accept-language', 'zh-CN,zh;q=0.9,en;q=0.8');
    if (!headers.has('accept')) headers.set('accept', 'text/html,application/xhtml+xml,*/*;q=0.8');
    if (jar) {
      const cookie = jar.headerFor(url.href);
      if (cookie) headers.set('cookie', cookie);
    }

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        ...init,
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : 'Error';
      const timedOut = name === 'TimeoutError' || name === 'AbortError';
      throw new NovaError(
        'CAS_UNREACHABLE',
        timedOut ? 'The CAS request timed out.' : 'Cannot reach the CAS server.',
        { retryable: true, cause: error, details: { url: `${url.origin}${url.pathname}` } },
      );
    }

    this.logger?.debug('cas request', {
      method: init.method ?? 'GET',
      path: url.pathname,
      status: response.status,
      cookies: response.headers.getSetCookie().map((line) => line.split('=')[0]?.trim()),
    });
    return response;
  }

  private async readBody(response: Response): Promise<string> {
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      throw new NovaError('CAS_PROTOCOL_ERROR', 'The CAS response body is unreasonably large.');
    }
    if (!response.body) return '';

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > MAX_BODY_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new NovaError('CAS_PROTOCOL_ERROR', 'The CAS response body is unreasonably large.');
        }
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof NovaError) throw error;
      const name = error instanceof Error ? error.name : '';
      if (name === 'AbortError' || name === 'TimeoutError') {
        throw new NovaError('CAS_UNREACHABLE', 'Reading the CAS response timed out.', {
          retryable: true,
          cause: error,
        });
      }
      throw new NovaError('CAS_UNREACHABLE', 'Failed to read the CAS response.', {
        retryable: true,
        cause: error,
      });
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  private resolveLocation(location: string | null, base: URL): string | undefined {
    if (!location) return undefined;
    try {
      return new URL(location, base).href;
    } catch {
      return undefined;
    }
  }
}

export function parseTicketResponse(xml: string): CasTicketValidation {
  const failure = /<(?:cas:)?authenticationFailure\b([^>]*)>([\s\S]*?)<\/(?:cas:)?authenticationFailure>/i.exec(
    xml,
  );
  if (failure) {
    const attrs = parseAttributes(`<x ${failure[1] ?? ''}>`);
    return {
      status: 'invalid',
      code: attrs.code ?? 'INVALID_TICKET',
      message: decodeEntities(stripTags(failure[2] ?? '')).slice(0, 500),
    };
  }

  const success = /<(?:cas:)?authenticationSuccess\b[^>]*>([\s\S]*?)<\/(?:cas:)?authenticationSuccess>/i.exec(
    xml,
  );
  if (!success) {
    return {
      status: 'invalid',
      code: 'UNKNOWN_RESPONSE',
      message: 'CAS did not return an authenticationSuccess or authenticationFailure element.',
    };
  }

  const block = success[1] ?? '';
  const userMatch = /<(?:cas:)?user>([\s\S]*?)<\/(?:cas:)?user>/i.exec(block);
  if (!userMatch?.[1]) {
    return {
      status: 'invalid',
      code: 'INVALID_RESPONSE',
      message: 'CAS authenticationSuccess did not contain a user element.',
    };
  }

  const attributes: Record<string, string | string[]> = {};
  const attributesBlock = /<(?:cas:)?attributes>([\s\S]*?)<\/(?:cas:)?attributes>/i.exec(block)?.[1];
  if (attributesBlock) {
    const valueRe = /<(?:cas:)?([A-Za-z0-9_.-]+)(?:\s[^>]*)?>([\s\S]*?)<\/(?:cas:)?\1>/g;
    let match: RegExpExecArray | null;
    while ((match = valueRe.exec(attributesBlock)) !== null) {
      const key = match[1];
      if (!key) continue;
      const value = decodeEntities(stripTags(match[2] ?? '')).trim();
      addAttribute(attributes, key, value);
    }
  }

  const legacyRe = /<(?:cas:)?attribute\b([^>]*?)\/?>/gi;
  let legacy: RegExpExecArray | null;
  while ((legacy = legacyRe.exec(block)) !== null) {
    const attrs = parseAttributes(`<x ${legacy[1] ?? ''}>`);
    if (!attrs.name) continue;
    addAttribute(attributes, attrs.name, decodeEntities(attrs.value ?? '').trim());
  }

  return {
    status: 'valid',
    username: decodeEntities(stripTags(userMatch[1])).trim(),
    attributes,
  };
}

function addAttribute(
  attributes: Record<string, string | string[]>,
  key: string,
  value: string,
): void {
  const existing = attributes[key];
  if (existing === undefined) {
    attributes[key] = value;
  } else if (Array.isArray(existing)) {
    existing.push(value);
  } else {
    attributes[key] = [existing, value];
  }
}
