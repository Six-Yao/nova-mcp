import type {
  Agent,
  BoxConnectionState,
  ManagedMcp,
  ManagedMcpInstallation,
  OAuthClientGrantView,
} from "../../core/api.js";
import {
  BROWSER_SCOPE,
  escapeHtml,
  FILE_DELIVERY_SCOPE,
} from "../../core/api.js";
import {
  buildPrincipals,
  findPrincipal,
  identityRow,
  notice,
  pageHeader,
  principalName,
  sectionHead,
  statusTag,
  type NoticeTone,
  type PrincipalOption,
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
  boxConnection: BoxConnectionState;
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

function boxConnectionView(state: BoxConnectionState): {
  label: string;
  description: string;
  tone: string;
} {
  if (state === "connected") {
    return {
      label: "已开通",
      description: "个人 Box 专用资料库已就绪，可通过已授权的 MCP 交付文件。",
      tone: "ok",
    };
  }
  if (state === "failed") {
    return {
      label: "开通失败",
      description: "本次登录未能开通 Box；重新登录 Nova 会自动重试。",
      tone: "bad",
    };
  }
  return {
    label: "未开通",
    description: "下次登录 Nova 时会自动开通个人 Box 专用资料库。",
    tone: "",
  };
}

function fileDeliveryNote(mcp: ManagedMcp): string {
  if (!mcp.allowedScopes.includes(FILE_DELIVERY_SCOPE)) return "";
  return `<p class="muted small">可将文件写入你的 Box 专用资料库，并让本地 Agent 通过单文件链接下载；Nova 不保存文件正文。</p>`;
}

function installForm(
  mcp: ManagedMcp,
  choices: readonly PrincipalOption[],
  index: number,
): string {
  if (choices.length === 0) return "";
  const id = `install-principal-${index}`;
  const browser = mcp.allowedScopes.includes(BROWSER_SCOPE);
  return `<form class="install-form" method="post" action="/dashboard/install">
  <input type="hidden" name="slug" value="${escapeHtml(mcp.slug)}">
  <label for="${id}" class="sr-only">选择安装 ${escapeHtml(mcp.name)} 的身份</label>
  <select id="${id}" name="principal" aria-label="安装 ${escapeHtml(mcp.name)} 到" required>
    ${choices.map((principal) => `<option value="${escapeHtml(principal.value)}">${escapeHtml(optionLabel(principal))}</option>`).join("")}
  </select>
  ${
    browser
      ? `<label style="flex-basis:100%;margin:0"><input type="checkbox" name="risk_ack" value="1" required> 我理解安装后，该 MCP 可在授权有效期间无需逐次确认地复用我的南大登录态访问公网 CAS 站点，并可操作网页、提交表单和修改数据。</label>`
      : ""
  }
  <button type="submit">${browser ? "确认并安装" : "安装"}</button>
</form>`;
}

export function renderDashboard(input: DashboardInput): string {
  const boxConnection = boxConnectionView(input.boxConnection);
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
  <div><h3><a href="/apps/${encodeURIComponent(managedMcp.slug)}">${escapeHtml(managedMcp.name)}</a></h3><p>${name}</p>${fileDeliveryNote(managedMcp)}</div>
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
  <div><h3>${escapeHtml(mcp.name)}</h3><p>${escapeHtml(mcp.description || "未提供说明。")}</p>${fileDeliveryNote(mcp)}</div>
  ${installForm(mcp, choices, index)}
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
  <div class="spread" style="margin-top:16px"><div><p><strong>Box 文件交付</strong></p><p class="muted">${escapeHtml(boxConnection.description)}</p></div><span class="tag ${boxConnection.tone}">${escapeHtml(boxConnection.label)}</span></div>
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
