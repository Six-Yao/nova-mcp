import {
  AppError,
  BROWSER_LOGIN_HANDOFF_TOOL,
  BROWSER_SCOPE,
  type AuthContext,
  type BrowserLoginOutcome,
  type IdentityAssertion,
  type Logger,
} from "../core/api.js";
import type { SessionService } from "../auth/api.js";
import type { BrowserLoginService } from "./browserLogin.js";
import {
  HttpManagedMcpToolInvoker,
  type ManagedMcpToolInvoker,
} from "./invoker.js";

export interface McpToolContext {
  auth: AuthContext | null;
  agentSessionId: string | null;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolResult {
  content: Array<{ type: string; [key: string]: unknown }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface OAuthScopeLookup {
  authorizedScopes(userId: string, clientId: string): Promise<string[]>;
}

export interface McpToolsOptions {
  oauthScopes?: OAuthScopeLookup;
  browserLogin?: BrowserLoginService;
  createInvoker?: (auth: AuthContext) => ManagedMcpToolInvoker;
}

const TOOLS: McpToolDefinition[] = [
  {
    name: "nju_login",
    description:
      "使用南京大学统一身份认证登录当前 Agent 会话。凭据只转发给 CAS，不会写入日志或断言。",
    inputSchema: {
      type: "object",
      properties: {
        username: { type: "string", description: "学号或工号" },
        password: { type: "string", description: "统一身份认证密码" },
      },
      required: ["username", "password"],
      additionalProperties: false,
    },
  },
  {
    name: "nju_status",
    description: "查看当前 Nova 用户、南京大学会话和 principal 状态。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "nju_logout",
    description: "退出当前南京大学会话，并吊销该用户的 OAuth token 与 Agent 绑定。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "nova_identity_assertion",
    description:
      "为已安装的受管 MCP 签发短期 Ed25519 身份断言。只返回身份与 scope，不返回用户数据。",
    inputSchema: {
      type: "object",
      properties: {
        audience: { type: "string" },
        scopes: { type: "array", items: { type: "string" } },
        ttlSeconds: { type: "integer", minimum: 60, maximum: 3600 },
      },
      required: ["audience"],
      additionalProperties: false,
    },
  },
  {
    name: "nova_list_mcps",
    description:
      "列出当前用户可用的受管 MCP，以及当前 principal 是否已安装。",
    inputSchema: {
      type: "object",
      properties: {
        installedOnly: {
          type: "boolean",
          description: "只返回当前 principal 已安装的 MCP。",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "nova_install_mcp",
    description:
      "为当前 Agent 或 OAuth 客户端安装受管 MCP，并授予允许范围内的数据能力。浏览器 MCP 首次调用返回 needsUserApproval；向用户说明风险并取得同意后，带 userApproved=true 重新调用即可安装。",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "受管 MCP 的稳定标识。" },
        userApproved: {
          type: "boolean",
          description: "用户已在对话中明确同意安装浏览器能力时传 true。",
        },
      },
      required: ["slug"],
      additionalProperties: false,
    },
  },
  {
    name: "nova_uninstall_mcp",
    description:
      "为当前 Agent 或 OAuth 客户端卸载受管 MCP，并撤销对应代理会话。",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "受管 MCP 的稳定标识。" },
      },
      required: ["slug"],
      additionalProperties: false,
    },
  },
  {
    name: "nova_list_mcp_tools",
    description:
      "读取一个已安装受管 MCP 的工具列表和输入 schema。",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "受管 MCP 的稳定标识。" },
      },
      required: ["slug"],
      additionalProperties: false,
    },
  },
  {
    name: "nova_call_mcp_tool",
    description:
      "在当前安装和授权范围内调用受管 MCP 的工具。遇到浏览器登录请求时，Nova 自动复检授权并完成南大登录握手；completed 表示控制权已回到子 MCP，应继续原操作，requires_human 时向用户转达 reason。不向 Agent 透传票据或登录地址。",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "受管 MCP 的稳定标识。" },
        tool: { type: "string", description: "子 MCP 的工具名。" },
        arguments: {
          type: "object",
          description: "子 MCP 工具参数。",
          additionalProperties: true,
        },
      },
      required: ["slug", "tool"],
      additionalProperties: false,
    },
  },
];

function textResult(value: unknown): McpToolResult {
  const structured =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  return {
    content: [{ type: "text", text: JSON.stringify(value, null, 2) }],
    ...(structured ? { structuredContent: structured } : {}),
  };
}

function requireAuth(context: McpToolContext): AuthContext {
  if (!context.auth) {
    throw new AppError("AUTH_REQUIRED", "请先登录南京大学账号。");
  }
  return context.auth;
}

function stringArg(args: Record<string, unknown>, name: string, max = 4096): string {
  const value = args[name];
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    throw new AppError("INVALID_INPUT", `${name} 缺失或格式不正确。`);
  }
  return value;
}

function booleanArg(
  args: Record<string, unknown>,
  name: string,
  fallback: boolean,
): boolean {
  const value = args[name];
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") {
    throw new AppError("INVALID_INPUT", `${name} 必须是布尔值。`);
  }
  return value;
}

function objectArg(
  args: Record<string, unknown>,
  name: string,
): Record<string, unknown> {
  const value = args[name];
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AppError("INVALID_INPUT", `${name} 必须是对象。`);
  }
  return value as Record<string, unknown>;
}

export class McpTools {
  constructor(
    private readonly sessions: SessionService,
    private readonly logger: Logger,
    private readonly options: McpToolsOptions = {},
  ) {}

  list(): McpToolDefinition[] {
    return TOOLS.map((tool) => structuredClone(tool));
  }

  async call(
    name: string,
    args: Record<string, unknown>,
    context: McpToolContext,
  ): Promise<McpToolResult> {
    switch (name) {
      case "nju_login":
        return this.login(args, context);
      case "nju_status": {
        if (!context.auth) {
          return textResult({ authenticated: false });
        }
        return textResult(await this.sessions.status(context.auth));
      }
      case "nju_logout": {
        const auth = requireAuth(context);
        await this.sessions.logout(auth.user.id);
        return textResult({ authenticated: false });
      }
      case "nova_identity_assertion":
        return this.assertion(args, requireAuth(context));
      case "nova_list_mcps":
        return this.listMcps(args, requireAuth(context));
      case "nova_install_mcp":
        return this.installMcp(args, requireAuth(context));
      case "nova_uninstall_mcp":
        return this.uninstallMcp(args, requireAuth(context));
      case "nova_list_mcp_tools":
        return this.listMcpTools(args, requireAuth(context));
      case "nova_call_mcp_tool":
        return this.callMcpTool(args, requireAuth(context));
      default:
        throw new AppError("INVALID_INPUT", `未知工具 ${name}。`);
    }
  }

  private async listMcps(
    args: Record<string, unknown>,
    auth: AuthContext,
  ): Promise<McpToolResult> {
    const installedOnly = booleanArg(args, "installedOnly", false);
    const available = await this.sessions.listAvailableManagedMcps(auth);
    const installations = await this.sessions.listInstallations(auth.user.id);
    const installed = new Map(
      installations
        .filter(
          ({ installation }) =>
            installation.principalKind === auth.principal.kind &&
            installation.principalId === auth.principal.id,
        )
        .map(({ installation, managedMcp }) => [managedMcp.id, installation]),
    );
    const mcps = available
      .filter((mcp) => !installedOnly || installed.has(mcp.id))
      .sort(
        (left, right) =>
          left.name.localeCompare(right.name) ||
          left.slug.localeCompare(right.slug),
      )
      .map((mcp) => {
        const installation = installed.get(mcp.id);
        return {
          slug: mcp.slug,
          name: mcp.name,
          description: mcp.description,
          scopes: mcp.allowedScopes,
          installed: Boolean(installation),
          grantedScopes: installation?.scopes ?? [],
          endpoint: `/mcp/${mcp.slug}`,
        };
      });
    return textResult({
      principal: {
        kind: auth.principal.kind,
        id: auth.principal.id,
      },
      mcps,
    });
  }

  private async installMcp(
    args: Record<string, unknown>,
    auth: AuthContext,
  ): Promise<McpToolResult> {
    const slug = stringArg(args, "slug", 64);
    const userApproved = booleanArg(args, "userApproved", false);
    const mcp = await this.sessions.getManagedMcpBySlug(slug);
    if (!mcp || mcp.status !== "published") {
      throw new AppError("NOT_FOUND", "MCP 不存在。");
    }
    let scopes = mcp.allowedScopes;
    if (auth.principal.kind === "oauth_client") {
      if (!this.options.oauthScopes) {
        throw new AppError("INTERNAL", "OAuth 安装暂不可用。");
      }
      const granted = new Set(
        await this.options.oauthScopes.authorizedScopes(
          auth.user.id,
          auth.principal.id,
        ),
      );
      scopes = mcp.allowedScopes.filter((scope) => granted.has(scope));
    }
    const browser = scopes.includes(BROWSER_SCOPE);
    if (browser && !userApproved) {
      return textResult({
        installed: false,
        slug,
        needsUserApproval: true,
        reason:
          "该 MCP 可以用你的南大登录态操作网页。请先向用户说明风险并取得同意，再带 userApproved=true 重新调用。",
      });
    }
    const installation = await this.sessions.installManagedMcp({
      userId: auth.user.id,
      principal: auth.principal,
      slug,
      scopes,
      ...(browser ? { riskAcknowledged: true } : {}),
    });
    return textResult({
      installed: true,
      slug,
      scopes: installation.scopes,
    });
  }

  private async uninstallMcp(
    args: Record<string, unknown>,
    auth: AuthContext,
  ): Promise<McpToolResult> {
    const slug = stringArg(args, "slug", 64);
    const removed = await this.sessions.uninstallManagedMcp({
      userId: auth.user.id,
      principal: auth.principal,
      slug,
    });
    return textResult({ removed, slug });
  }

  private async listMcpTools(
    args: Record<string, unknown>,
    auth: AuthContext,
  ): Promise<McpToolResult> {
    const slug = stringArg(args, "slug", 64);
    const listed = await this.invoker(auth).listTools(slug);
    const tools = listed.filter(
      (tool) =>
        !(
          tool &&
          typeof tool === "object" &&
          (tool as { name?: unknown }).name === BROWSER_LOGIN_HANDOFF_TOOL
        ),
    );
    return textResult({ slug, tools });
  }

  private async callMcpTool(
    args: Record<string, unknown>,
    auth: AuthContext,
  ): Promise<McpToolResult> {
    const slug = stringArg(args, "slug", 64);
    const tool = stringArg(args, "tool", 128);
    const toolArgs = objectArg(args, "arguments");
    if (tool === BROWSER_LOGIN_HANDOFF_TOOL) {
      throw new AppError(
        "ACCESS_DENIED",
        "该握手工具只能由 Nova 在受管 MCP 返回登录标记后调用。",
      );
    }
    const result = await this.invoker(auth).callTool(slug, tool, toolArgs);
    const reserved =
      result.structuredContent &&
      Object.prototype.hasOwnProperty.call(
        result.structuredContent,
        "novaBrowserLogin",
      );
    if (!reserved) return result;
    if (!this.options.browserLogin) {
      throw new AppError("INVALID_INPUT", "浏览器登录能力未启用。");
    }
    const outcome = await this.options.browserLogin.handleProviderResult(
      auth,
      slug,
      result,
    );
    if (!outcome) {
      throw new AppError("INVALID_INPUT", "浏览器登录请求标记无效。");
    }
    return textResult(browserLoginToolView(slug, outcome));
  }

  private invoker(auth: AuthContext): ManagedMcpToolInvoker {
    if (this.options.createInvoker) {
      return this.options.createInvoker(auth);
    }
    return new HttpManagedMcpToolInvoker({
      sessions: this.sessions,
      auth,
      logger: this.logger,
    });
  }

  private async login(
    args: Record<string, unknown>,
    context: McpToolContext,
  ): Promise<McpToolResult> {
    if (!context.agentSessionId) {
      throw new AppError("INVALID_INPUT", "nju_login 只适用于 Agent 会话。");
    }
    const username = stringArg(args, "username", 64);
    const password = stringArg(args, "password", 256);
    const auth = await this.sessions.loginAgent(
      context.agentSessionId,
      username,
      password,
    );
    this.logger.info("agent login completed", { userId: auth.user.id });
    return textResult({
      authenticated: true,
      userId: auth.user.id,
      njuSub: auth.user.njuSub,
      agentId: auth.agentId,
      authTime: auth.njuSession.authTime.toISOString(),
    });
  }

  private async assertion(
    args: Record<string, unknown>,
    auth: AuthContext,
  ): Promise<McpToolResult> {
    const audience = stringArg(args, "audience", 200);
    const scopes = Array.isArray(args.scopes)
      ? args.scopes.filter((scope): scope is string => typeof scope === "string")
      : undefined;
    const ttl = typeof args.ttlSeconds === "number" ? args.ttlSeconds : undefined;
    const assertion: IdentityAssertion = await this.sessions.assertion(
      auth,
      audience,
      scopes,
      ttl,
    );
    return textResult(assertion);
  }
}

function browserLoginToolView(
  slug: string,
  outcome: BrowserLoginOutcome,
): Record<string, unknown> {
  return {
    status: outcome.status,
    mcp: slug,
    ...(outcome.reason ? { reason: outcome.reason } : {}),
  };
}

export function toolError(error: unknown): McpToolResult {
  const appError =
    error instanceof AppError
      ? error
      : new AppError("INTERNAL", "工具执行失败。", { cause: error });
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          error: {
            code: appError.code,
            message: appError.expose ? appError.message : "工具执行失败。",
          },
        }),
      },
    ],
    isError: true,
  };
}
