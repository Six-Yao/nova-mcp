import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AppConfig, AuthContext, Logger } from '../core/api.js';
import type { SessionService } from '../auth/api.js';
import type { ToolContext } from './context.js';
import { registerTools } from './tools.js';

export interface McpServerContext {
  config: AppConfig;
  service: SessionService;
  logger: Logger;
}

/**
 * Streamable HTTP creates one server per request so tools close over that
 * request's AuthContext.
 */
export function createMcpServer(context: McpServerContext, toolContext: ToolContext): McpServer {
  const server = new McpServer(
    { name: 'nova-mcp', version: context.config.version },
    {
      instructions:
        'nova-mcp 管理南京大学统一身份认证会话。' +
        'Host 支持 OAuth 时会自动完成浏览器登录和授权；使用 Agent 会话且尚未登录时，调用 nju_login，把返回的一次性链接交给用户在浏览器中打开。' +
        '不要让用户在对话里发送密码，也不要复制令牌；登录完成后当前 Host 会自动获得授权，不需要修改 MCP 配置。' +
        '会话模式下认证绑定在 Mcp-Session-Id 上；OAuth 模式使用 Authorization: Bearer。' +
        '用 nju_status 查看登录态，用 nju_verify 主动校验，用 nju_whoami 查看身份，用 nju_logout 退出。' +
        'nova_identity_assertion 只能为已注册且当前 Agent 或 OAuth 客户端已安装的 audience 签发短期断言，scope 不能超过安装授权。' +
        '所有工具只操作当前会话所属用户的数据，绝不接受 user_id 参数。',
    },
  );
  registerTools(server, context.service, context.logger, toolContext);
  return server;
}
