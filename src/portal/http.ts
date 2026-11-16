import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  AppConfig,
  Logger,
  SignedCookieCodec,
} from '../core/api.js';
import {
  PORTAL_COOKIE,
  clearCookie,
  clientIp,
  headerValue,
  isNovaError,
  readCookie,
  readForm,
  redirect,
  sendHtml,
  setCookie,
  toPublicError,
} from '../core/api.js';
import type { SessionService } from '../auth/api.js';
import type { SlidingWindowRateLimiter } from './rateLimit.js';
import {
  agentLoginErrorPage,
  agentLoginPage,
  agentLoginSuccessPage,
  dashboardPage,
  errorPage,
  loginPage,
} from './pages.js';

/** Everything portal HTML handlers need; the server module owns the lifecycle. */
export interface PortalContext {
  config: AppConfig;
  service: SessionService;
  logger: Logger;
  mcpUrl: string;
  portalUrl: string;
  loginLimiter: SlidingWindowRateLimiter;
  sessionCookie: SignedCookieCodec;
}

export async function handlePortal(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  context: PortalContext,
): Promise<void> {
  if (req.method === 'GET' && url.pathname === '/') {
    if (portalUserId(req, context)) redirect(res, '/dashboard');
    else redirect(res, '/login');
    return;
  }

  if (req.method === 'GET' && url.pathname === '/agent-login') {
    const state = url.searchParams.get('state') ?? '';
    const pending = await context.service.findAgentLogin(state);
    if (!pending) {
      sendHtml(
        res,
        404,
        agentLoginErrorPage('登录链接已失效或已被使用。请回到 Agent 重新调用 nju_login。'),
      );
      return;
    }
    const info = context.service.agentLoginPageInfo(pending);
    sendHtml(res, 200, agentLoginPage({ ...info, state }));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/agent-login') {
    await agentLoginAction(req, res, context);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/login') {
    if (portalUserId(req, context)) {
      redirect(res, '/dashboard');
      return;
    }
    const notice = url.searchParams.get('logged_out') === '1' ? '已退出南京大学会话。' : undefined;
    sendHtml(res, 200, loginPage({ ...(notice ? { notice } : {}) }));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/login') {
    await loginAction(req, res, context);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/dashboard') {
    const userId = requirePortal(req, res, context);
    if (!userId) return;
    await renderDashboard(req, res, context, userId, url);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/verify') {
    await verifyAction(req, res, context);
    return;
  }

  if (req.method === 'POST' && url.pathname === '/logout') {
    await logoutAction(req, res, context);
    return;
  }

  sendHtml(res, 404, errorPage(404, '页面不存在。'));
}

async function agentLoginAction(
  req: IncomingMessage,
  res: ServerResponse,
  context: PortalContext,
): Promise<void> {
  if (!assertSameOrigin(req, res, context)) return;

  let form: URLSearchParams;
  try {
    form = await readForm(req);
  } catch {
    sendHtml(res, 400, agentLoginErrorPage('提交内容无效，请回到 Agent 重新获取链接。'));
    return;
  }

  const state = form.get('state') ?? '';
  const username = (form.get('username') ?? '').trim();
  const password = form.get('password') ?? '';
  const pending = await context.service.findAgentLogin(state);
  if (!pending) {
    sendHtml(
      res,
      404,
      agentLoginErrorPage('登录链接已失效或已被使用。请回到 Agent 重新调用 nju_login。'),
    );
    return;
  }
  const info = context.service.agentLoginPageInfo(pending);

  const ip = clientIp(req, context.config);
  const limit = context.loginLimiter.consume(ip);
  if (!limit.allowed) {
    res.setHeader('retry-after', String(limit.retryAfterSeconds));
    sendHtml(
      res,
      429,
      agentLoginPage({
        ...info,
        state,
        error: `登录尝试过于频繁，请 ${limit.retryAfterSeconds} 秒后再试。`,
      }),
    );
    return;
  }

  if (!username || username.length > 128 || !password || password.length > 256) {
    sendHtml(
      res,
      400,
      agentLoginPage({ ...info, state, username, error: '请输入有效的学号和密码。' }),
    );
    return;
  }

  try {
    const outcome = await context.service.completeAgentLogin(state, username, password, {
      ipHash: context.service.ipHash(ip),
      userAgent: headerValue(req.headers['user-agent']),
    });
    setCookie(
      res,
      PORTAL_COOKIE,
      context.sessionCookie.issue(outcome.user.id),
      context.config.portal.sessionTtlSeconds,
      context.config.portal.secureCookies,
    );
    sendHtml(
      res,
      200,
      agentLoginSuccessPage({
        displayName: outcome.user.displayName ?? outcome.user.username ?? '南京大学用户',
        clientName: info.clientName,
        portalUrl: context.portalUrl,
      }),
    );
  } catch (error) {
    const publicError = toPublicError(error);
    context.logger.warn('agent login failed', {
      code: publicError.code,
      ipHash: context.service.ipHash(ip),
    });
    const message =
      publicError.code === 'AUTH_REQUIRED'
        ? publicError.message
        : loginErrorMessage(publicError);
    sendHtml(
      res,
      publicError.code === 'AUTH_REQUIRED' ? 409 : loginStatus(publicError.code),
      agentLoginPage({ ...info, state, username, error: message }),
    );
  }
}

async function loginAction(
  req: IncomingMessage,
  res: ServerResponse,
  context: PortalContext,
): Promise<void> {
  if (!assertSameOrigin(req, res, context)) return;
  const ip = clientIp(req, context.config);
  const limit = context.loginLimiter.consume(ip);
  if (!limit.allowed) {
    res.setHeader('retry-after', String(limit.retryAfterSeconds));
    sendHtml(
      res,
      429,
      loginPage({ error: `登录尝试过于频繁，请 ${limit.retryAfterSeconds} 秒后再试。` }),
    );
    return;
  }

  let form: URLSearchParams;
  try {
    form = await readForm(req);
  } catch {
    sendHtml(res, 400, loginPage({ error: '提交内容无效，请重试。' }));
    return;
  }
  const username = (form.get('username') ?? '').trim();
  const password = form.get('password') ?? '';
  if (!username || username.length > 128 || !password || password.length > 256) {
    sendHtml(res, 400, loginPage({ username, error: '请输入有效的学号和密码。' }));
    return;
  }

  try {
    const outcome = await context.service.login(username, password, {
      ipHash: context.service.ipHash(ip),
      userAgent: headerValue(req.headers['user-agent']),
    });
    setCookie(
      res,
      PORTAL_COOKIE,
      context.sessionCookie.issue(outcome.user.id),
      context.config.portal.sessionTtlSeconds,
      context.config.portal.secureCookies,
    );
    redirect(res, '/dashboard?login=1');
  } catch (error) {
    const publicError = toPublicError(error);
    context.logger.warn('portal login failed', {
      code: publicError.code,
      ipHash: context.service.ipHash(ip),
    });
    const status = loginStatus(publicError.code);
    sendHtml(res, status, loginPage({ username, error: loginErrorMessage(publicError) }));
  }
}

async function verifyAction(
  req: IncomingMessage,
  res: ServerResponse,
  context: PortalContext,
): Promise<void> {
  if (!assertSameOrigin(req, res, context)) return;
  const userId = requirePortal(req, res, context);
  if (!userId) return;
  try {
    const outcome = await context.service.verifyForUser(userId);
    redirect(res, outcome.valid ? '/dashboard?verified=1' : '/dashboard?invalid=1');
  } catch (error) {
    await renderDashboard(req, res, context, userId, new URL('/dashboard', 'http://localhost'), error);
  }
}

async function logoutAction(
  req: IncomingMessage,
  res: ServerResponse,
  context: PortalContext,
): Promise<void> {
  if (!assertSameOrigin(req, res, context)) return;
  const userId = requirePortal(req, res, context);
  if (!userId) return;
  try {
    await context.service.logoutForUser(userId);
  } catch (error) {
    // Do not clear the portal cookie or claim success when the database write
    // failed: the Agent bindings and NJU session would still be live.
    context.logger.warn('portal logout failed', { error });
    redirect(res, '/dashboard?logout_failed=1');
    return;
  }
  clearCookie(res, PORTAL_COOKIE, context.config.portal.secureCookies);
  redirect(res, '/login?logged_out=1');
}

async function renderDashboard(
  req: IncomingMessage,
  res: ServerResponse,
  context: PortalContext,
  userId: string,
  url: URL,
  error?: unknown,
): Promise<void> {
  try {
    const report = await context.service.statusForUser(userId);
    const notice = dashboardNotice(url);
    const publicError = error ? toPublicError(error) : null;
    sendHtml(
      res,
      publicError ? statusForPortalError(publicError.code) : 200,
      dashboardPage({
        report,
        mcpUrl: context.mcpUrl,
        ...(notice ? { notice } : {}),
        ...(publicError ? { error: publicError.message } : {}),
      }),
    );
  } catch (caught) {
    if (isNovaError(caught) && caught.code === 'AUTH_REQUIRED') {
      clearCookie(res, PORTAL_COOKIE, context.config.portal.secureCookies);
      redirect(res, '/login');
      return;
    }
    throw caught;
  }
}

function requirePortal(
  req: IncomingMessage,
  res: ServerResponse,
  context: PortalContext,
): string | null {
  const userId = portalUserId(req, context);
  if (userId) return userId;
  clearCookie(res, PORTAL_COOKIE, context.config.portal.secureCookies);
  redirect(res, '/login');
  return null;
}

function portalUserId(req: IncomingMessage, context: PortalContext): string | null {
  return context.sessionCookie.read(readCookie(req, PORTAL_COOKIE));
}

function dashboardNotice(url: URL): string | undefined {
  const notices: Record<string, string> = {
    login: '门户登录成功。每个 Agent 仍需调用一次 nju_login 完成授权，不需要配置令牌。',
    verified: '南京大学会话校验成功，保活时间已顺延。',
    invalid: '南京大学会话已失效，请重新登录。',
    logout_failed: '退出未完成，服务端未确认清除授权。请稍后重试。',
  };
  for (const [key, message] of Object.entries(notices)) {
    if (url.searchParams.get(key) === '1') return message;
  }
  return undefined;
}

function assertSameOrigin(
  req: IncomingMessage,
  res: ServerResponse,
  context: PortalContext,
): boolean {
  const origin = headerValue(req.headers.origin);
  if (origin) {
    try {
      if (new URL(origin).origin !== new URL(context.config.portal.publicBaseUrl).origin) {
        sendHtml(res, 403, errorPage(403, '跨站请求已被拒绝。'));
        return false;
      }
    } catch {
      sendHtml(res, 403, errorPage(403, '请求来源无效。'));
      return false;
    }
  }
  const site = headerValue(req.headers['sec-fetch-site']);
  if (site === 'cross-site') {
    sendHtml(res, 403, errorPage(403, '跨站请求已被拒绝。'));
    return false;
  }
  return true;
}

function loginStatus(code: string): number {
  if (code === 'CAS_LOGIN_REJECTED') return 401;
  if (code === 'CAS_UNREACHABLE') return 502;
  return 400;
}

function statusForPortalError(code: string): number {
  if (code === 'AUTH_REQUIRED') return 401;
  if (code === 'NOT_FOUND') return 404;
  if (code === 'CAS_UNREACHABLE') return 502;
  return 400;
}

function loginErrorMessage(error: ReturnType<typeof toPublicError>): string {
  switch (error.code) {
    case 'CAS_CAPTCHA_FAILED':
      return '南京大学滑动验证未通过，请重试。';
    case 'CAS_UNREACHABLE':
      return '暂时无法连接南京大学 CAS，请稍后重试。';
    default:
      return error.message;
  }
}
