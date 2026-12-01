import {
  escapeHtml,
  type Agent,
  type DataResourceDescriptor,
  type ManagedMcp,
  type ManagedMcpInstallation,
  type OAuthClient,
  type OAuthClientGrantView,
  type User,
} from "../core/api.js";

export interface InstallationView {
  installation: ManagedMcpInstallation;
  managedMcp: ManagedMcp;
}

export interface PageUser {
  user: User;
  njuSessionActive: boolean;
}

function defaultDeviceLabel(clientName: string): string {
  return Array.from(clientName.replace(/\s+/g, " ").trim())
    .slice(0, 80)
    .join("");
}

const STYLE = `
:root{color-scheme:light;--ink:#18212f;--muted:#64748b;--line:#dbe3ee;--paper:#ffffff;--wash:#f4f7fb;--accent:#2457d6;--accent-soft:#e9efff;--danger:#b42318;--ok:#087443}
*{box-sizing:border-box}
body{margin:0;font:15px/1.65 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--ink);background:var(--wash)}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
header{background:var(--paper);border-bottom:1px solid var(--line)}
nav{max-width:980px;margin:0 auto;padding:14px 22px;display:flex;gap:18px;align-items:center;flex-wrap:wrap}
nav strong{margin-right:auto;font-size:17px;letter-spacing:.01em}
main{max-width:980px;margin:0 auto;padding:36px 22px 64px}
h1{font-size:30px;line-height:1.2;margin:0 0 10px}h2{font-size:20px;margin:28px 0 12px}h3{font-size:16px;margin:20px 0 8px}
p.lead{font-size:17px;color:var(--muted);max-width:720px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px}
.card{background:var(--paper);border:1px solid var(--line);border-radius:14px;padding:20px}
.card h3{margin-top:0}
.muted{color:var(--muted)}.small{font-size:13px}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.spread{display:flex;gap:16px;justify-content:space-between;align-items:flex-start;flex-wrap:wrap}
label{display:block;font-weight:600;margin:14px 0 6px}
input,select{width:100%;padding:10px 12px;border:1px solid #b9c5d6;border-radius:9px;background:var(--paper);font:inherit}
.check{display:flex;gap:9px;align-items:flex-start;margin:8px 0;font-weight:500}
.check input{width:auto;margin-top:4px}
button,.button{display:inline-block;border:0;border-radius:9px;padding:10px 16px;background:var(--accent);color:#fff;font:inherit;font-weight:650;cursor:pointer}
button.secondary,.button.secondary{background:var(--accent-soft);color:var(--accent)}
button.danger{background:var(--danger)}
.badge{display:inline-block;border-radius:999px;padding:2px 9px;font-size:12px;background:var(--accent-soft);color:var(--accent)}
.ok{color:var(--ok)}.danger-text{color:var(--danger)}
.notice{border-left:4px solid var(--accent);background:var(--accent-soft);padding:12px 14px;border-radius:8px;margin:16px 0}
.notice.error{border-color:var(--danger);background:#fef1f0;color:#7a271a}
.consent{max-width:640px;margin:18px auto 0;padding:40px 32px;text-align:center}
.consent-mark{width:58px;height:58px;border-radius:18px;background:var(--accent-soft);color:var(--accent);display:grid;place-items:center;margin:0 auto 18px;font-size:24px;font-weight:750}
.consent-label{margin:0;color:var(--muted);font-size:12px;font-weight:700;letter-spacing:.12em;text-transform:uppercase}
.consent-client{font-size:26px;line-height:1.2;margin:8px 0 0}
.consent-copy{max-width:500px;margin:14px auto 0;color:var(--muted)}
.consent-actions{display:flex;justify-content:center;gap:12px;flex-wrap:wrap;margin-top:26px}
code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px}
pre{background:#111827;color:#e5e7eb;padding:16px;border-radius:10px;overflow:auto}
table{width:100%;border-collapse:collapse;background:var(--paper);border:1px solid var(--line);border-radius:12px;overflow:hidden}
th,td{text-align:left;padding:11px 12px;border-bottom:1px solid var(--line);vertical-align:top}
th{background:var(--wash);font-size:13px}
tr:last-child td{border-bottom:0}
footer{max-width:980px;margin:0 auto;padding:0 22px 36px;color:var(--muted);font-size:13px}
`;

export interface LayoutOptions {
  title: string;
  user?: PageUser | null;
}

export function layout(content: string, options: LayoutOptions): string {
  const userLink = options.user
    ? `<a href="/dashboard">控制台</a><a href="/docs">接入文档</a>`
    : `<a href="/docs">接入文档</a><a href="/login">登录</a>`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(options.title)} · Nova</title>
  <style>${STYLE}</style>
</head>
<body>
  <header><nav><strong><a href="/">Nova</a></strong>${userLink}</nav></header>
  <main>${content}</main>
  <footer>Nova 只负责身份与会话代理。下游不会收到密码、CASTGC 或门户 Cookie。</footer>
</body>
</html>`;
}

export function renderHome(mcps: ManagedMcp[], user: PageUser | null): string {
  const cards =
    mcps.length === 0
      ? `<div class="card"><p class="muted">暂无已发布的 MCP。管理员可通过 CLI 注册。</p></div>`
      : mcps
          .map(
            (mcp) => `<article class="card">
  <div class="spread"><h3>${escapeHtml(mcp.name)}</h3><span class="badge">${escapeHtml(mcp.slug)}</span></div>
  <p class="muted">${escapeHtml(mcp.description || "未提供描述。")}</p>
  <p class="small muted">Scope：${escapeHtml(mcp.allowedScopes.join(" ") || "无")}</p>
  <a class="button" href="/apps/${encodeURIComponent(mcp.slug)}">安装</a>
</article>`,
          )
          .join("");
  return layout(
    `<h1>南京大学身份，接入任意 MCP</h1>
<p class="lead">Nova 把 CAS 登录、会话保活、OAuth 2.1 和受管 MCP 代理封装成一个服务。Host 只需配置一个 URL，用户浏览器完成登录与授权。</p>
<div class="grid">${cards}</div>`,
    { title: "Nova MCP", user },
  );
}

function renderResourceTable(resources: readonly DataResourceDescriptor[]): string {
  if (resources.length === 0) {
    return `<p class="muted">当前没有已发布的数据接口。</p>`;
  }
  const rows = resources
    .map(
      (resource) => `<tr>
<td><code>${escapeHtml(resource.namespace)}/${escapeHtml(resource.resource)}</code></td>
<td><code>${escapeHtml(resource.scope)}</code></td>
<td>${resource.params.length === 0 ? "—" : resource.params.map((param) => `<code>${escapeHtml(param)}</code>`).join(", ")}</td>
<td><code>${escapeHtml(resource.schema)}</code> v${escapeHtml(String(resource.version))}</td>
<td>${escapeHtml(resource.description)}</td>
</tr>`,
    )
    .join("");
  return `<table><tr><th>resource</th><th>scope</th><th>参数</th><th>schema</th><th>功能</th></tr>${rows}</table>`;
}

export function renderDocs(
  baseUrl: string,
  resources: readonly DataResourceDescriptor[],
): string {
  const origin = escapeHtml(new URL(baseUrl).origin);
  return layout(
    `<h1>下游接入</h1>
<p class="lead">受管 MCP 使用短期 Ed25519 断言识别用户；数据由子 MCP 在工具执行时按需调用 <code>/nju/v1/resources</code>。</p>
<h2>1. 连接受管 MCP</h2>
<pre>{
  "mcpServers": {
    "calendar": {
      "url": "${escapeHtml(baseUrl)}/mcp/calendar"
    }
  }
}</pre>
<p class="muted">客户端使用 OAuth 连接；Nova 在每次请求重新检查安装、scope 与南京大学会话。</p>
<h2>2. 授权方式</h2>
<p>MCP 注册时声明的 <code>allowed_scopes</code> 是数据能力上限。Agent 安装整体授予全部上限；OAuth 安装整体授予该客户端已授权且不超过上限的 scope。用户不逐项选择；子 MCP 在工具执行时只调用自己需要的 resource。</p>
<p class="muted">Agent 安装整体授予该 MCP 声明的全部 scope；OAuth 安装授予客户端已授权且不超过上限的 scope。OAuth 授权页整体授予本次请求的全部 scope，每次数据请求仍会复检南京大学会话、安装状态和 scope。</p>
<h2>3. 验签身份断言</h2>
<table><tr><th>检查项</th><th>要求</th></tr>
<tr><td>算法</td><td>只接受 <code>EdDSA</code></td></tr>
<tr><td>公钥</td><td><code>${escapeHtml(baseUrl)}/.well-known/nova-jwks.json</code></td></tr>
<tr><td>aud</td><td>固定为本 MCP 注册的 audience</td></tr>
<tr><td>iss</td><td>固定为 <code>${origin}</code></td></tr>
<tr><td>scope</td><td>确认授权后再执行操作</td></tr>
</table>
<h2>4. 拉取数据</h2>
<pre>GET ${escapeHtml(baseUrl)}/nju/v1/resources
Authorization: Bearer &lt;X-Nova-Data-Token&gt;</pre>
<p>Nova 把短期 data token 放在 <code>X-Nova-Data-Token</code> 请求头转发给上游；调用数据面时把它放进 <code>Authorization: Bearer</code>。数据 token 只用于数据面，不能访问 <code>/mcp</code>。</p>
<p class="muted">数据面不接受任意 URL、host 或自定义 header。数据仅在用户会话有效且安装未撤销时返回。</p>
<h2>5. 当前数据接口</h2>
<p>以下目录由当前注册的 adapter 生成；scope 是能力上限，子 MCP 在工具执行时按需选择 resource。</p>
${renderResourceTable(resources)}
<p><code>term</code> 可选，形如 <code>2026-2027-1</code>。课表来自 ehall「我的课表」。没有注册 resource 的 scope 不会出现在目录中。</p>
<h3>academic/timetable</h3>
<pre>{
  "schema": "nju.academic.timetable",
  "version": 1,
  "resource": "nju://academic/timetable?term=2026-2027-1",
  "retrievedAt": "2026-11-30T02:00:00.000Z",
  "data": {
    "courses": [{
      "id": "course-1",
      "name": "示例课程",
      "teacher": "示例教师",
      "location": "示例楼 101",
      "weekday": 1,
      "startSection": 1,
      "endSection": 2,
      "weeks": [1, 2, 3]
    }]
  }
}</pre>
<p class="muted">字符串字段缺失时返回空串，数值字段缺失时为 <code>0</code>，<code>weeks</code> 缺失时为空数组。同一课程有多个上课时段时会展开为多条 <code>courses</code>，<code>id</code> 不保证唯一；下游不要把空值当作真实排课。</p>
<h2>6. 作为受管 MCP 接入</h2>
<p>开发完成后，把以下信息交给 Nova 管理员注册。注册只写网关配置，不需要修改 Nova 代码。</p>
<table><tr><th>参数</th><th>要求</th></tr>
<tr><td><code>slug</code></td><td>稳定标识，匹配 <code>^[a-z0-9][a-z0-9-]{0,63}$</code>；对外路径为 <code>/mcp/&lt;slug&gt;</code>，全局唯一。</td></tr>
<tr><td><code>name</code></td><td>用户可见名称。</td></tr>
<tr><td><code>audience</code></td><td>身份断言的 <code>aud</code>，全局唯一；通常与 <code>slug</code> 相同。</td></tr>
<tr><td><code>upstream_url</code></td><td>子 MCP 的 Streamable HTTP 地址，必须使用 HTTPS 且从 Nova 服务可达；不能是浏览器本地地址。</td></tr>
<tr><td><code>allowed_scopes</code></td><td>该 MCP 可申请的数据能力上限，例如 <code>nju-academic:read</code>；只能使用已发布 resource 的 scope。</td></tr>
<tr><td><code>description</code></td><td>目录中的功能摘要；工具 schema 由客户端连接 MCP 后获取。</td></tr>
<tr><td><code>required_attributes</code></td><td>可选。身份属性白名单，例如 <code>{"affiliation":["student"]}</code>；省略表示只要求已登录。</td></tr>
</table>
<p>子 MCP 必须从 <code>X-Nova-Data-Token</code> 读取数据凭证，并在工具执行期间调用数据面；不要依赖客户端原始 <code>Authorization</code>、Cookie 或长期 token。</p>
<p class="muted">注册前确认上游 <code>initialize</code> 和 <code>tools/list</code> 可用，且服务不记录或转发客户端凭据。注册完成后，客户端通过 <code>/mcp/&lt;slug&gt;</code> 连接并完成安装。</p>`,
    { title: "接入文档" },
  );
}

export function renderLogin(returnTo: string, state: string, error?: string): string {
  return layout(
    `<h1>登录 Nova</h1>
<p class="lead">凭据只用于南京大学统一身份认证。Nova 只保存加密后的 CASTGC，不会把它交给下游。</p>
${error ? `<div class="notice error">${escapeHtml(error)}</div>` : ""}
<form method="post" action="/login" class="card">
  <input type="hidden" name="returnTo" value="${escapeHtml(returnTo)}">
  <input type="hidden" name="state" value="${escapeHtml(state)}">
  <label for="username">学号 / 工号</label>
  <input id="username" name="username" autocomplete="username" required>
  <label for="password">密码</label>
  <input id="password" name="password" type="password" autocomplete="current-password" required>
  <div class="row" style="margin-top:18px"><button type="submit">登录</button><a href="/">返回</a></div>
</form>`,
    { title: "登录" },
  );
}

export function renderDashboard(input: {
  user: PageUser;
  installations: InstallationView[];
  agents: Agent[];
  clients: OAuthClientGrantView[];
  message?: string;
}): string {
  const installs =
    input.installations.length === 0
      ? `<p class="muted">尚未安装 MCP。</p>`
      : `<table><tr><th>MCP</th><th>Principal</th><th>Scope</th><th></th></tr>${input.installations
          .map(
            ({ installation, managedMcp }) => `<tr>
  <td><a href="/apps/${encodeURIComponent(managedMcp.slug)}">${escapeHtml(managedMcp.name)}</a></td>
  <td><code>${escapeHtml(installation.principalKind)}:${escapeHtml(installation.principalId)}</code></td>
  <td class="small">${escapeHtml(installation.scopes.join(" ") || "无")}</td>
  <td><form method="post" action="/apps/${encodeURIComponent(managedMcp.slug)}"><input type="hidden" name="action" value="uninstall"><input type="hidden" name="principalKind" value="${escapeHtml(installation.principalKind)}"><input type="hidden" name="principalId" value="${escapeHtml(installation.principalId)}"><button class="secondary" type="submit">卸载</button></form></td>
</tr>`,
          )
          .join("")}</table>`;
  const clients =
    input.clients.length === 0
      ? `<p class="muted">暂无 OAuth 授权。</p>`
      : input.clients
          .map(
            (client) =>
              `<div class="spread" style="padding:12px 0;border-bottom:1px solid var(--line)">
  <div><strong>${escapeHtml(client.deviceLabel)}</strong><p class="small muted" style="margin:2px 0 0">${escapeHtml(client.clientName)} · <code>${escapeHtml(client.clientId)}</code></p></div>
  <form method="post" action="/oauth/clients/revoke"><input type="hidden" name="client_id" value="${escapeHtml(client.clientId)}"><button class="danger" type="submit">撤销授权</button></form>
</div>`,
          )
          .join("");
  return layout(
    `<h1>控制台</h1>
${input.message ? `<div class="notice">${escapeHtml(input.message)}</div>` : ""}
<div class="card">
  <div class="spread">
    <div><h3 style="margin:0">${escapeHtml(input.user.user.njuSub)}</h3><p class="muted small" style="margin:4px 0 0">Nova 用户 ${escapeHtml(input.user.user.id)}</p></div>
    <span class="badge ${input.user.njuSessionActive ? "ok" : "danger-text"}">${input.user.njuSessionActive ? "南大会话有效" : "南大会话已失效"}</span>
  </div>
  <form method="post" action="/logout" style="margin-top:16px"><button class="danger" type="submit">退出登录</button></form>
</div>
<h2>已安装 MCP</h2>${installs}
<h2>Agent</h2>
${input.agents.length === 0 ? `<p class="muted">暂无 Agent 身份。</p>` : input.agents.map((agent) => `<div class="row" style="margin:8px 0"><span>${escapeHtml(agent.clientName)}</span><code class="small">${escapeHtml(agent.id)}</code></div>`).join("")}
<h2>OAuth 授权</h2>${clients}`,
    { title: "控制台", user: input.user },
  );
}

export function renderApp(input: {
  user: PageUser;
  mcp: ManagedMcp;
  agents: Agent[];
  clients: OAuthClientGrantView[];
  installations: InstallationView[];
  message?: string;
}): string {
  const principals = [
    ...input.agents.map((agent) => ({
      kind: "agent" as const,
      id: agent.id,
      label: `Agent · ${agent.clientName}`,
    })),
    ...input.clients.map((client) => ({
      kind: "oauth_client" as const,
      id: client.clientId,
      label: `OAuth · ${client.deviceLabel}`,
    })),
  ];
  const options = principals
    .map(
      (principal) =>
        `<option value="${principal.kind}:${escapeHtml(principal.id)}">${escapeHtml(principal.label)}</option>`,
    )
    .join("");
  const current = input.installations
    .filter(({ managedMcp }) => managedMcp.id === input.mcp.id)
    .map(
      ({ installation }) => `<li><code>${escapeHtml(installation.principalKind)}:${escapeHtml(installation.principalId)}</code> · ${escapeHtml(installation.scopes.join(" ") || "无")}</li>`,
    )
    .join("");
  return layout(
    `<div class="spread"><div><h1>${escapeHtml(input.mcp.name)}</h1><p class="lead">${escapeHtml(input.mcp.description || "未提供描述。")}</p></div><span class="badge">${escapeHtml(input.mcp.slug)}</span></div>
${input.message ? `<div class="notice">${escapeHtml(input.message)}</div>` : ""}
<div class="grid">
  <section class="card">
    <h3>安装 / 更新授权</h3>
    ${principals.length === 0 ? `<p class="muted">还没有可安装的 principal。先通过 Agent 登录或 OAuth 客户端连接 Nova。</p>` : `<form method="post" action="/apps/${encodeURIComponent(input.mcp.slug)}">
      <input type="hidden" name="action" value="install">
      <label for="principal">安装给</label>
      <select id="principal" name="principal" required>${options}</select>
      <p class="muted small">安装后，该 Agent 可使用这个 MCP 声明的数据能力；具体调用由它按需决定。</p>
      <div class="row" style="margin-top:16px"><button type="submit">安装</button></div>
    </form>`}
  </section>
  <section class="card">
    <h3>当前安装</h3>
    ${current ? `<ul>${current}</ul>` : `<p class="muted">尚未安装到当前 MCP。</p>`}
    <p class="small muted">卸载会撤销安装并立即使该 principal 的代理会话失效。</p>
  </section>
</div>
<p style="margin-top:22px"><a href="/dashboard">返回控制台</a></p>`,
    { title: input.mcp.name, user: input.user },
  );
}

export function renderConsent(input: {
  user: PageUser;
  client: OAuthClient;
  params: Record<string, string>;
  error?: string;
}): string {
  const hidden = Object.entries(input.params)
    .map(
      ([key, value]) =>
        `<input type="hidden" name="${escapeHtml(key)}" value="${escapeHtml(value)}">`,
    )
    .join("");
  return layout(
    `<form method="post" action="/oauth/authorize" class="card consent">
  ${hidden}
  <div class="consent-mark">N</div>
  <p class="consent-label">授权请求</p>
  <h1 class="consent-client">${escapeHtml(input.client.clientName)}</h1>
  <p class="lead consent-copy">请求使用你的南京大学身份连接 Nova。</p>
  <label for="device_label">设备备注</label>
  <input id="device_label" name="device_label" value="${escapeHtml(defaultDeviceLabel(input.client.clientName))}">
  <p class="small muted">用于在控制台区分同名客户端、设备或工作区。</p>
  ${input.error ? `<div class="notice error">${escapeHtml(input.error)}</div>` : ""}
  <p class="muted">授权后，它只能访问你已安装的 MCP。数据由子 MCP 按需调用，Nova 不会把密码、CASTGC 或门户 Cookie 交给它。</p>
  <div class="consent-actions">
    <button type="submit" name="decision" value="allow">允许授权</button>
    <button type="submit" name="decision" value="deny" class="secondary">取消</button>
  </div>
</form>
<p class="small muted" style="text-align:center">请求方 ID：${escapeHtml(input.client.clientId)} · 你可以随时在控制台撤销授权。</p>`,
    { title: "授权", user: input.user },
  );
}
