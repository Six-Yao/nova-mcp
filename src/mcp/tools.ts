import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { NovaError, toPublicError } from '../core/api.js';
import type { Logger } from '../core/api.js';
import type { SessionService, StatusReport } from '../auth/api.js';
import type { ToolContext } from './context.js';

export const TOOL_COUNT = 6;

const STATUS_TEXT: Record<string, string> = {
  active: '有效',
  expired: '待校验/可能已过期',
  invalid: '已失效',
  logged_out: '已退出',
  superseded: '已被新登录替代',
};

export function registerTools(
  server: McpServer,
  service: SessionService,
  logger: Logger,
  toolContext: ToolContext,
): void {
  if (!toolContext.auth) {
    registerUnauthenticatedTools(server, service, logger, toolContext);
    return;
  }

  const context = toolContext.auth;
  const user = context.user;

  server.registerTool(
    'nju_status',
    {
      title: '查看南京大学登录态',
      description:
        '查看当前 Nova 用户的南京大学登录状态、最近校验时间、会话有效期，以及已授权的 Agent 和 OAuth 客户端。' +
        '不会返回 CASTGC、密码或令牌明文。',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () =>
      runTool('nju_status', logger, async () => {
        const report = await service.status(context);
        return ok(statusSummary(report), report);
      }),
  );

  server.registerTool(
    'nju_verify',
    {
      title: '校验并续登南京大学会话',
      description:
        '主动向南京大学 CAS 校验当前登录态；有效时顺延保活时间。失效时返回重新登录链接。' +
        '不会返回 CASTGC 或密码。',
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async () =>
      runTool('nju_verify', logger, async () => {
        const outcome = await service.verify(context);
        if (outcome.valid) {
          return ok(`南京大学会话有效（${outcome.user.username ?? outcome.user.displayName ?? user.id}）。`, outcome);
        }
        const link = outcome.loginUrl
          ? `\n请把下面的链接交给用户，让用户在浏览器中重新登录：\n${outcome.loginUrl}`
          : '';
        return ok(`南京大学会话已失效。${link}`, outcome);
      }),
  );

  server.registerTool(
    'nju_whoami',
    {
      title: '查看南京大学身份',
      description:
        '向南京大学 CAS 重新确认当前身份，并返回统一身份认证释放的属性（如学号、姓名、院系）。' +
        '不会返回 CASTGC 或密码。',
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async () =>
      runTool('nju_whoami', logger, async () => {
        const outcome = await service.whoami(context);
        return ok(
          `当前南京大学身份：${outcome.user.username ?? outcome.user.displayName ?? user.id}`,
          outcome,
        );
      }),
  );

  server.registerTool(
    'nju_logout',
    {
      title: '退出南京大学账号',
      description:
        '退出南京大学账号：清除 Nova 保存的 CASTGC，清除所有 Agent 的登录绑定，并吊销所有 OAuth 令牌。' +
        '完成后所有 Agent 都需要重新调用 nju_login。',
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    async () =>
      runTool('nju_logout', logger, async () => {
        const outcome = await service.logout(context);
        if (!outcome.loggedOut) return ok('当前没有可退出的南京大学会话。', outcome);
        const cleaned = [
          outcome.clearedAgentSessions > 0 ? `${outcome.clearedAgentSessions} 个 Agent 授权` : null,
          outcome.revokedOAuthGrants > 0 ? `${outcome.revokedOAuthGrants} 个 OAuth 令牌` : null,
        ]
          .filter((value): value is string => Boolean(value))
          .join('、');
        return ok(
          `已退出南京大学会话，Nova 保存的 CASTGC 已清除` +
            `${outcome.casNotified ? '，并已通知 CAS' : '（CAS 通知失败）'}` +
            `${cleaned ? `；同时清除了 ${cleaned}` : ''}。` +
            '后续请求需要重新调用 nju_login。',
          outcome,
        );
      }),
  );

  server.registerTool(
    'nova_identity_assertion',
    {
      title: '签发短期身份断言',
      description:
        '为已注册且已安装到当前 Agent 的受管 MCP 签发短期 Ed25519 身份断言（JWT）。' +
        '只能为自己已安装的 audience 签发，不能指定任意受众；断言不包含 CASTGC、密码或长期令牌。' +
        '如果还未安装，请让用户先在门户首页把目标 MCP 安装到当前 Agent。',
      inputSchema: {
        audience: z.string().min(1).max(200).describe('受管 MCP 的 audience，必须已注册并安装到当前 Agent'),
        scopes: z.array(z.string().min(1).max(64)).max(32).optional().describe('请求的 scope，必须是当前安装已授权的子集；省略则使用全部已授权 scope'),
        ttlSeconds: z.number().int().min(60).max(3600).optional().describe('有效期，默认 300 秒'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args) =>
      runTool('nova_identity_assertion', logger, async () => {
        const outcome = await service.assertion(context, {
          audience: args.audience,
          ...(args.scopes ? { scopes: args.scopes } : {}),
          ...(args.ttlSeconds ? { ttlSeconds: args.ttlSeconds } : {}),
        });
        return ok(
          `已签发面向 ${outcome.audience} 的身份断言，有效期至 ${outcome.expiresAt}。`,
          outcome,
        );
      }),
  );

  server.registerTool(
    'nju_login',
    {
      title: '登录南京大学',
      description:
        '返回一个一次性的南京大学登录链接。用户在浏览器中登录后，当前 Agent 会自动获得授权，' +
        '不需要复制令牌或修改 MCP 配置。不要让用户在对话里发送密码。',
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async () => runTool('nju_login', logger, async () => loginResult(service, toolContext)),
  );
}

function registerUnauthenticatedTools(
  server: McpServer,
  service: SessionService,
  logger: Logger,
  toolContext: ToolContext,
): void {
  const message = unauthenticatedMessage(toolContext);

  const unavailable = async (): Promise<CallToolResult> => ({
    isError: true,
    content: [{ type: 'text', text: message }],
    structuredContent: { error: { code: 'AUTH_REQUIRED', message } },
  });

  // Keep the same tool surface so an unauthenticated host gets an actionable
  // nju_login instead of a missing-tool error.
  const tools = [
    ['nju_status', '查看南京大学登录态', '需要先登录南京大学。'],
    ['nju_verify', '校验南京大学会话', '需要先登录南京大学。'],
    ['nju_whoami', '查看南京大学身份', '需要先登录南京大学。'],
    ['nju_logout', '退出南京大学账号', '需要先登录南京大学。'],
    ['nova_identity_assertion', '签发短期身份断言', '需要先登录南京大学。'],
  ] as const;

  for (const [name, title, description] of tools) {
    server.registerTool(name, { title, description, inputSchema: {} }, unavailable);
  }

  server.registerTool(
    'nju_login',
    {
      title: '登录南京大学',
      description:
        '返回一个一次性的南京大学登录链接。登录完成后，当前 Agent 会自动获得授权，不需要复制令牌。',
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async () => runTool('nju_login', logger, async () => loginResult(service, toolContext)),
  );
}

async function loginResult(
  service: SessionService,
  toolContext: ToolContext,
): Promise<CallToolResult> {
  const session = toolContext.agentSession;
  const auth = toolContext.auth;

  if (auth) {
    const name = auth.user.username ?? auth.user.display_name ?? auth.user.id;
    const active = await service.hasActiveSession(auth.user.id);
    if (active) {
      return ok(
        `当前 Agent 已登录南京大学（${name}）。如需切换账号，请先调用 nju_logout，再调用 nju_login。`,
        { mode: 'already', user: name },
      );
    }
  }

  if (session) {
    const started = await service.createAgentLogin(session);
    const client = started.clientName ? `（请求方：${started.clientName}）` : '';
    const lead = auth
      ? '当前南京大学会话已失效。请在浏览器中打开下面的链接重新登录'
      : '请在浏览器中打开下面的链接登录南京大学';
    return ok(
      `${lead}${client}：\n${started.url}\n\n` +
        '链接 10 分钟内有效。登录完成后直接回到当前 Agent 继续，不需要复制任何令牌或修改配置。',
      {
        mode: 'agent',
        url: started.url,
        expiresAt: started.expiresAt,
        clientName: started.clientName,
        reauth: Boolean(auth),
      },
    );
  }

  if (auth?.method === 'oauth') {
    return ok(
      `当前 OAuth 授权对应的南京大学会话已失效。请在 MCP Host 中重新完成 OAuth 授权；` +
        `也可以先打开 ${service.loginUrl()} 恢复南京大学登录，然后重试。`,
      { mode: 'oauth', url: service.loginUrl() },
    );
  }

  throw new NovaError(
    'SESSION_REQUIRED',
    '这个 MCP Host 没有把 Mcp-Session-Id 带回来，Nova 无法把浏览器登录绑定到当前 Agent。' +
      '请换用支持 MCP 会话的 Host，或使用 OAuth。',
  );
}

function unauthenticatedMessage(toolContext: ToolContext): string {
  if (toolContext.agentSession) {
    return '这个 Agent 还没有登录南京大学。请调用 nju_login，在浏览器中打开返回的链接；登录后无需修改配置。';
  }
  return '这个 MCP Host 没有提供可用的 MCP 会话（Mcp-Session-Id），Nova 无法把浏览器登录绑定到当前 Agent。' +
    '请换用支持 MCP 会话的 Host，或使用 OAuth。';
}

function statusSummary(report: StatusReport): string {
  const name = report.user.username ?? report.user.displayName ?? report.user.id;
  if (!report.session) return `${name}：尚未登录南京大学。`;
  const state = STATUS_TEXT[report.session.status] ?? report.session.status;
  const verified = report.session.lastVerifiedAt
    ? `，最近校验 ${beijingTime(report.session.lastVerifiedAt)}`
    : '';
  const agents = `${report.agentSessionCount} 个 Agent 已授权`;
  const oauth = report.oauthGrantCount > 0 ? `，${report.oauthGrantCount} 个 OAuth 客户端已授权` : '';
  return `${name}：${state}${verified}（北京时间）；${agents}${oauth}。`;
}

function beijingTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Shanghai',
  }).format(date)}`;
}

async function runTool(
  name: string,
  logger: Logger,
  fn: () => Promise<CallToolResult>,
): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    const publicError = toPublicError(error);
    logger.warn('MCP tool failed', { tool: name, code: publicError.code, error });
    return {
      isError: true,
      content: [{ type: 'text', text: `操作失败：${publicError.message}` }],
      structuredContent: { error: publicError },
    };
  }
}

function ok(text: string, structured: unknown): CallToolResult {
  return {
    content: [{ type: 'text', text }],
    structuredContent: structured as Record<string, unknown>,
  };
}
