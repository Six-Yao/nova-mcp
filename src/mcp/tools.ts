import {
  AppError,
  type AuthContext,
  type IdentityAssertion,
  type Logger,
} from "../core/api.js";
import type { SessionService } from "../auth/api.js";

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
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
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

export class McpTools {
  constructor(
    private readonly sessions: SessionService,
    private readonly logger: Logger,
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
      default:
        throw new AppError("INVALID_INPUT", `未知工具 ${name}。`);
    }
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
