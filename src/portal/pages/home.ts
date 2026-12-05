import type {
  Agent,
  ManagedMcp,
  OAuthClientGrantView,
} from "../../core/api.js";
import { escapeHtml } from "../../core/api.js";
import {
  arrowIcon,
  buildPrincipals,
  findPrincipal,
  identityRow,
  linkRow,
  pageHeader,
  principalName,
  sectionHead,
} from "../components.js";
import { heroMark, layout, type PageUser } from "../layout.js";
import type { InstallationView } from "./dashboard.js";

export interface HomePageInput {
  mcps: ManagedMcp[];
  user: PageUser | null;
  baseUrl: string;
}

export function renderHome(input: HomePageInput): string {
  const base = input.baseUrl.replace(/\/$/, "");
  const connectExample = `<span class="k">"mcpServers"</span>: {
  <span class="k">"nova"</span>: { <span class="k">"url"</span>: <span class="s">"${escapeHtml(base)}/mcp"</span> }
}`;
  const apps =
    input.mcps.length === 0
      ? `<p class="empty-hint">应用目录正在准备中。</p>`
      : `<div class="app-list">${input.mcps
          .map(
            (mcp) =>
              linkRow(
                `/apps/${encodeURIComponent(mcp.slug)}`,
                mcp.name,
                mcp.description || "未提供说明。",
                arrowIcon(),
              ),
          )
          .join("")}</div>`;
  const primary = input.user
    ? `<a class="button" href="/dashboard">进入控制台</a>`
    : `<a class="button" href="/login?returnTo=%2Fdashboard">登录并开始</a>`;
  return layout(
    `<section class="hero">
  <div class="hero-grid">
    <div class="hero-copy">
      ${heroMark()}
      <p class="eyebrow">NJU OAuth Verification &amp; Access</p>
      <h1>用一个连接，把南大身份带进 MCP</h1>
      <p class="lead">Nova 封装 CAS 登录、会话保活、OAuth 2.1 与受管 MCP 代理。客户端只需一个 URL，用户在浏览器完成登录和授权。</p>
      <div class="hero-actions">${primary}<a class="button secondary" href="/docs/quick-start">查看接入文档</a></div>
    </div>
    <div class="term">
      <div class="term-bar"><i></i><i></i><i></i><span>客户端配置示例</span></div>
      <pre><code>${connectExample}</code></pre>
    </div>
  </div>
</section>
${sectionHead("可用应用", "安装和连接管理统一在控制台完成。")}
${apps}
${sectionHead("给 MCP 开发者", "把身份和数据访问交给 Nova，应用专注自己的工具。")}
<div class="dev-note">
  <p>受管 MCP 只接收短期身份断言和协议头；数据由上游在工具执行时通过受控资源接口按需拉取。</p>
  <p>注册参数、上游要求和身份断言检查见<a class="text-link" href="/docs/registration">注册说明</a>。</p>
</div>`,
    { title: "Nova MCP", user: input.user, activeNav: "home" },
  );
}

export interface AppPageInput {
  user: PageUser;
  mcp: ManagedMcp;
  installations: InstallationView[];
  agents: Agent[];
  clients: OAuthClientGrantView[];
}

export function renderApp(input: AppPageInput): string {
  const principals = buildPrincipals(input.agents, input.clients);
  const connections = input.installations
    .filter(({ managedMcp }) => managedMcp.id === input.mcp.id)
    .map(({ installation }) => {
      const principal = findPrincipal(
        principals,
        installation.principalKind,
        installation.principalId,
      );
      return principal
        ? identityRow(principalName(principal), null)
        : identityRow("已失效的连接", null);
    })
    .join("");
  return layout(
    `${pageHeader(input.mcp.name, input.mcp.description || "未提供说明。", "应用详情")}
<div class="row" style="margin-top:28px"><a class="button" href="/dashboard">前往控制台管理</a><a class="text-link" href="/docs/quick-start">查看连接说明</a></div>
${sectionHead("当前连接", "为当前账户建立连接的 Agent 和 OAuth 客户端。")}
${connections || `<p class="empty-hint">还没有为这个应用建立连接。安装入口在控制台。</p>`}`,
    { title: input.mcp.name, user: input.user, activeNav: "home" },
  );
}

export function renderErrorPage(input: {
  status: number;
  message: string;
  user?: PageUser | null;
}): string {
  return layout(
    `<section class="error-page">
  <div class="error-code">${escapeHtml(input.status)}</div>
  <h1>请求没有完成</h1>
  <p class="lead">${escapeHtml(input.message)}</p>
  <div class="row" style="justify-content:center"><a class="button" href="/">返回首页</a><a class="button secondary" href="/dashboard">打开控制台</a></div>
</section>`,
    { title: String(input.status), user: input.user, activeNav: "home" },
  );
}
