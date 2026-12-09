import type {
  Agent,
  ManagedMcp,
  ManagedMcpInstallation,
  OAuthClientGrantView,
} from "../../core/api.js";
import { BROWSER_SCOPE, escapeHtml } from "../../core/api.js";
import {
  buildPrincipals,
  browserRiskPanel,
  findPrincipal,
  identityRow,
  notice,
  pageHeader,
  principalName,
  sectionHead,
  statusTag,
  type NoticeTone,
  type PrincipalOption,
  type BrowserRiskNotice,
} from "../components.js";
import { layout, type PageUser } from "../layout.js";

export interface InstallationView {
  installation: ManagedMcpInstallation;
  managedMcp: ManagedMcp;
}

export interface DashboardInput {
  user: PageUser;
  installations: InstallationView[];
  availableMcps: ManagedMcp[];
  agents: Agent[];
  clients: OAuthClientGrantView[];
  browserRisk?: BrowserRiskNotice | null;
  message?: string;
  messageTone?: NoticeTone;
}

function connectionKey(
  managedMcpId: string,
  kind: string,
  principalId: string,
): string {
  return `${managedMcpId}:${kind}:${principalId}`;
}

function optionLabel(principal: PrincipalOption): string {
  return principal.secondary
    ? `${principal.primary} · ${principal.secondary}`
    : principal.primary;
}

function installForm(
  mcp: ManagedMcp,
  choices: readonly PrincipalOption[],
  index: number,
  browserRisk: BrowserRiskNotice | null | undefined,
): string {
  if (choices.length === 0) return "";
  const id = `install-principal-${index}`;
  const highRisk = mcp.allowedScopes.includes(BROWSER_SCOPE);
  if (highRisk && !browserRisk) {
    return `<div class="install-form high-risk">${browserRiskPanel(null, `install-${index}`)}</div>`;
  }
  return `<form class="install-form${highRisk ? " high-risk" : ""}" method="post" action="/dashboard/install">
  <input type="hidden" name="slug" value="${escapeHtml(mcp.slug)}">
  <div class="install-form-row">
  <label for="${id}" class="sr-only">选择安装 ${escapeHtml(mcp.name)} 的身份</label>
  <select id="${id}" name="principal" aria-label="安装 ${escapeHtml(mcp.name)} 到" required>
    ${choices.map((principal) => `<option value="${escapeHtml(principal.value)}">${escapeHtml(optionLabel(principal))}</option>`).join("")}
  </select>
  <button type="submit">安装</button>
  </div>
  ${highRisk ? browserRiskPanel(browserRisk ?? null, `install-${index}`) : ""}
</form>`;
}

export function renderDashboard(input: DashboardInput): string {
  const principals = buildPrincipals(input.agents, input.clients);
  const installedKeys = new Set(
    input.installations.map(({ installation, managedMcp }) =>
      connectionKey(
        managedMcp.id,
        installation.principalKind,
        installation.principalId,
      ),
    ),
  );
  const installed = input.installations
    .map(({ installation, managedMcp }) => {
      const principal = findPrincipal(
        principals,
        installation.principalKind,
        installation.principalId,
      );
      const action = `<form class="inline" method="post" action="/dashboard/uninstall">
  <input type="hidden" name="slug" value="${escapeHtml(managedMcp.slug)}">
  <input type="hidden" name="principal" value="${escapeHtml(`${installation.principalKind}:${installation.principalId}`)}">
  <button class="secondary" type="submit">卸载</button>
</form>`;
      const name = principal
        ? principalName(principal)
        : escapeHtml("已失效的身份");
      return `<div class="install-row">
  <div><h3><a href="/apps/${encodeURIComponent(managedMcp.slug)}">${escapeHtml(managedMcp.name)}</a></h3><p>${name}</p></div>
  ${action}
</div>`;
    })
    .join("");
  const available = input.availableMcps
    .map((mcp, index) => {
      const choices = principals.filter(
        (principal) =>
          !installedKeys.has(
            connectionKey(mcp.id, principal.kind, principal.id),
          ),
      );
      if (choices.length === 0) return "";
      return `<div class="install-row">
  <div><h3>${escapeHtml(mcp.name)}</h3><p>${escapeHtml(mcp.description || "未提供说明。")}</p></div>
  ${installForm(mcp, choices, index, input.browserRisk)}
</div>`;
    })
    .join("");
  const clients = input.clients
    .map((client) => {
      const principal = findPrincipal(
        principals,
        "oauth_client",
        client.clientId,
      );
      const action = `<form class="inline" method="post" action="/oauth/clients/revoke">
  <input type="hidden" name="client_id" value="${escapeHtml(client.clientId)}">
  <button class="text-danger" type="submit">撤销授权</button>
</form>`;
      return identityRow(
        principal ? principalName(principal) : escapeHtml(client.deviceLabel),
        null,
        action,
      );
    })
    .join("");
  const agents = input.agents
    .map((agent) => identityRow(escapeHtml(agent.clientName), null))
    .join("");
  const mainSections = [
    installed
      ? `${sectionHead("已安装 MCP", "断开后，该身份立即失去对应的代理会话。", "installed")}${installed}`
      : "",
    available
      ? `${sectionHead("可安装 MCP", "选择要连接的身份。权限检查仍在服务端完成。", "available")}${available}`
      : "",
  ].join("");
  const sideSections = [
    `<section class="panel account-block" id="account">
  <div class="spread"><div><h2>账户状态</h2><p class="muted">${escapeHtml(input.user.user.njuSub)}</p></div>${statusTag(input.user.njuSessionActive, "南大会话有效", "南大会话已失效")}</div>
  <form method="post" action="/logout" style="margin-top:18px"><button class="quiet" type="submit">退出登录</button></form>
</section>`,
    clients
      ? `<section class="panel" id="oauth"><h3>OAuth 授权</h3>${clients}</section>`
      : "",
    agents
      ? `<section class="panel" id="identities"><h3>身份</h3>${agents}</section>`
      : "",
  ].join("");
  return layout(
    `${pageHeader("控制台", "管理应用连接、OAuth 授权和当前身份。")}
${input.message ? notice(input.message, input.messageTone ?? "info") : ""}
<div class="dashboard-grid" style="margin-top:30px">
  <div class="dashboard-main">${mainSections || `<p class="empty-hint">连接一个 OAuth 客户端或 Agent 后，可在这里安装应用。</p>`}</div>
  <aside class="dashboard-side">${sideSections}</aside>
</div>`,
    {
      title: "控制台",
      user: input.user,
      activeNav: "dashboard",
      width: "dashboard",
    },
  );
}
