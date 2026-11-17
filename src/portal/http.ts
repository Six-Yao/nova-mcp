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
  appsPage,
  dashboardPage,
  docsPage,
  errorPage,
  homePage,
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
    const catalog = await context.service.listManagedMcpCatalog();
    sendHtml(
      res,
      200,
      homePage({
        catalog,
        loggedIn: Boolean(portalUserId(req, context)),
        mcpUrl: context.mcpUrl,
      }),
    );
    return;
  }

  if (req.method === 'GET' && url.pathname === '/docs') {
    const catalog = await context.service.listManagedMcpCatalog();
    sendHtml(
      res,
      200,
      docsPage({
        mcpUrl: context.mcpUrl,
        catalog,
        loggedIn: Boolean(portalUserId(req, context)),
      }),
    );
    return;
  }

  const appsMatch = /^\/apps\/([a-z0-9][a-z0-9-]{0,63})$/.exec(url.pathname);
  if (appsMatch) {
    const slug = appsMatch[1] ?? '';
    if (req.method === 'GET') {
      const userId = requirePortal(req, res, context);
      if (!userId) return;
      await renderApps(req, res, context, userId, slug, url);
      return;
    }
  }

  const installMatch = /^\/apps\/([a-z0-9][a-z0-9-]{0,63})\/(install|uninstall)$/.exec(
    url.pathname,
  );
  if (req.method === 'POST' && installMatch) {
    await installAction(req, res, context, installMatch[1] ?? '', installMatch[2] ?? '');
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
    const next = safeNextPath(url.searchParams.get('next'));
    if (portalUserId(req, context)) {
      redirect(res, next ?? '/dashboard');
      return;
    }
    const notice = url.searchParams.get('logged_out') === '1' ? '已退出南京大学会话。' : undefined;
    sendHtml(
      res,
      200,
      loginPage({ ...(notice ? { notice } : {}), ...(next ? { next } : {}) }),
    );
    return;
  }

  if (req.method === 'POST' && url.pathname === '/login') {
    await loginAction(req, res, context, url);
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
  url: URL,
): Promise<void> {
  if (!assertSameOrigin(req, res, context)) return;
  const next = safeNextPath(url.searchParams.get('next'));
  const ip = clientIp(req, context.config);
  const limit = context.loginLimiter.consume(ip);
  if (!limit.allowed) {
    res.setHeader('retry-after', String(limit.retryAfterSeconds));
    sendHtml(
      res,
      429,
      loginPage({
        error: `登录尝试过于频繁，请 ${limit.retryAfterSeconds} 秒后再试。`,
        ...(next ? { next } : {}),
      }),
    );
    return;
  }

  let form: URLSearchParams;
  try {
    form = await readForm(req);
  } catch {
    sendHtml(res, 400, loginPage({ error: '提交内容无效，请重试。', ...(next ? { next } : {}) }));
    return;
  }
  const username = (form.get('username') ?? '').trim();
  const password = form.get('password') ?? '';
  if (!username || username.length > 128 || !password || password.length > 256) {
    sendHtml(res, 400, loginPage({ username, error: '请输入有效的学号和密码。', ...(next ? { next } : {}) }));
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
    redirect(res, next ?? '/dashboard?login=1');
  } catch (error) {
    const publicError = toPublicError(error);
    context.logger.warn('portal login failed', {
      code: publicError.code,
      ipHash: context.service.ipHash(ip),
    });
    const status = loginStatus(publicError.code);
    sendHtml(res, status, loginPage({
      username,
      error: loginErrorMessage(publicError),
      ...(next ? { next } : {}),
    }));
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

async function renderApps(
  req: IncomingMessage,
  res: ServerResponse,
  context: PortalContext,
  userId: string,
  slug: string,
  url: URL,
): Promise<void> {
  const [catalog, principals, installations] = await Promise.all([
    context.service.listManagedMcpCatalog(),
    context.service.listManagedPrincipals(userId),
    context.service.listManagedInstallations(userId),
  ]);
  const mcp = catalog.find((entry) => entry.slug === slug);
  if (!mcp) {
    sendHtml(res, 404, errorPage(404, '没有找到这个 MCP。'));
    return;
  }
  const notice =
    url.searchParams.get('installed') === '1'
      ? '已安装。现在可以在对应客户端使用该 MCP。'
      : url.searchParams.get('uninstalled') === '1'
        ? '已卸载，访问已立即撤销。'
        : undefined;
  sendHtml(
    res,
    200,
    appsPage({ mcp, principals, installations, mcpUrl: context.mcpUrl, ...(notice ? { notice } : {}) }),
  );
}

async function installAction(
  req: IncomingMessage,
  res: ServerResponse,
  context: PortalContext,
  slug: string,
  action: string,
): Promise<void> {
  if (!assertSameOrigin(req, res, context)) return;
  const userId = requirePortal(req, res, context);
  if (!userId) return;
  let form: URLSearchParams;
  try {
    form = await readForm(req);
  } catch {
    sendHtml(res, 400, errorPage(400, '提交内容无效。'));
    return;
  }
  const raw = (form.get('principal') ?? '').trim();
  const separator = raw.indexOf(':');
  const kind = separator > 0 ? raw.slice(0, separator) : '';
  const principalId = separator > 0 ? raw.slice(separator + 1) : '';
  if (
    (kind !== 'agent' && kind !== 'oauth_client') ||
    !principalId ||
    principalId.length > 200 ||
    !/^[A-Za-z0-9_.:-]+$/.test(principalId)
  ) {
    sendHtml(res, 400, errorPage(400, '请选择一个有效的客户端。'));
    return;
  }

  try {
    if (action === 'install') {
      await context.service.installManagedMcpForUser(userId, {
        slug,
        principalKind: kind,
        principalId,
      });
      redirect(res, `/apps/${encodeURIComponent(slug)}?installed=1`);
    } else {
      await context.service.uninstallManagedMcpForUser(userId, {
        slug,
        principalKind: kind,
        principalId,
      });
      redirect(res, `/apps/${encodeURIComponent(slug)}?uninstalled=1`);
    }
  } catch (error) {
    const publicError = toPublicError(error);
    context.logger.warn('managed mcp install action failed', {
      slug,
      action,
      code: publicError.code,
    });
    const [catalog, principals, installations] = await Promise.all([
      context.service.listManagedMcpCatalog(),
      context.service.listManagedPrincipals(userId),
      context.service.listManagedInstallations(userId),
    ]);
    const mcp = catalog.find((entry) => entry.slug === slug);
    if (!mcp) {
      sendHtml(res, 404, errorPage(404, '没有找到这个 MCP。'));
      return;
    }
    sendHtml(
      res,
      statusForPortalError(publicError.code),
      appsPage({ mcp, principals, installations, mcpUrl: context.mcpUrl, error: publicError.message }),
    );
  }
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
    const [report, installations] = await Promise.all([
      context.service.statusForUser(userId),
      context.service.listManagedInstallations(userId),
    ]);
    const notice = dashboardNotice(url);
    const publicError = error ? toPublicError(error) : null;
    sendHtml(
      res,
      publicError ? statusForPortalError(publicError.code) : 200,
      dashboardPage({
        report,
        mcpUrl: context.mcpUrl,
        installations,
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
  if (code === 'AUTH_REQUIRED' || code === 'NO_ACTIVE_SESSION') return 401;
  if (code === 'ACCESS_DENIED') return 403;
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

/**
 * Only allow a path on this portal. Reject protocol-relative URLs, backslashes
 * and control characters so `next` can never become an open redirect.
 */
function safeNextPath(raw: string | null): string | null {
  if (!raw || raw.length > 512 || !raw.startsWith('/') || raw.startsWith('//')) return null;
  if (raw.includes('\\') || /[\u0000-\u001f\u007f]/.test(raw)) return null;
  try {
    const parsed = new URL(raw, 'http://portal.invalid');
    if (parsed.origin !== 'http://portal.invalid') return null;
    // Dot-segment normalisation can turn `/..//host` into `//host`; never let
    // the final Location become protocol-relative.
    if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//')) return null;
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return null;
  }
}
