import type {
  ManagedInstallationView,
  ManagedMcpPublicView,
  ManagedPrincipalView,
  StatusReport,
} from '../auth/api.js';

export interface LoginPageInput {
  error?: string;
  notice?: string;
  username?: string;
  /** Same-origin path to continue after login; never an absolute URL. */
  next?: string;
}

export interface AgentLoginPageInput {
  state: string;
  clientName: string | null;
  clientVersion: string | null;
  expiresAt: string;
  error?: string;
  notice?: string;
  username?: string;
}

export interface DashboardPageInput {
  report: StatusReport;
  mcpUrl: string;
  installations?: ManagedInstallationView[];
  notice?: string;
  error?: string;
}

export interface HomePageInput {
  catalog: ManagedMcpPublicView[];
  loggedIn: boolean;
  /** Public base URL of the managed MCP endpoint, including any configured path. */
  mcpUrl: string;
}

export interface AppsPageInput {
  mcp: ManagedMcpPublicView;
  principals: ManagedPrincipalView[];
  installations: ManagedInstallationView[];
  mcpUrl: string;
  notice?: string;
  error?: string;
}

const CSS = `
:root{color-scheme:light;--ink:#15171c;--muted:#646b78;--line:#e3e6ec;--bg:#f6f7f9;--card:#fff;--accent:#7a1f2b;--accent2:#9b2c3a;--ok:#18794e;--warn:#9a6700;--bad:#b42318;--code:#0f172a}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif}
a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
.wrap{max-width:920px;margin:0 auto;padding:32px 20px 64px}
.top{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:28px}
.brand{display:flex;align-items:baseline;gap:10px}.brand strong{font-size:20px;letter-spacing:.2px}.brand span{color:var(--muted);font-size:13px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:24px;box-shadow:0 1px 2px rgba(16,24,40,.04);margin-bottom:18px}
h1{font-size:26px;line-height:1.25;margin:0 0 8px}h2{font-size:17px;margin:0 0 4px}h3{font-size:14px;margin:0 0 8px;color:var(--muted);font-weight:600}
p{margin:0 0 12px}.muted{color:var(--muted)}.small{font-size:13px}.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.hero{padding:34px 28px}.hero p{max-width:620px}
label{display:block;font-weight:600;font-size:13px;margin:14px 0 6px}
input[type=text],input[type=password]{width:100%;padding:11px 12px;border:1px solid #cfd5df;border-radius:9px;font:inherit;background:#fff;color:var(--ink)}
input:focus{outline:2px solid rgba(122,31,43,.22);border-color:var(--accent)}
button,.btn{appearance:none;border:1px solid transparent;border-radius:9px;padding:9px 14px;font:inherit;font-weight:600;cursor:pointer;background:var(--accent);color:#fff;display:inline-flex;align-items:center;gap:6px}
button:hover,.btn:hover{background:var(--accent2);text-decoration:none}
button.secondary{background:#fff;color:var(--ink);border-color:#cfd5df}button.secondary:hover{background:#f3f4f6}
button.danger{background:#fff;color:var(--bad);border-color:#f0b8b4}button.danger:hover{background:#fff5f4}
button.tiny{padding:5px 9px;font-size:12px;border-radius:7px}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.between{display:flex;justify-content:space-between;gap:16px;align-items:flex-start;flex-wrap:wrap}
.stack{display:grid;gap:10px}
.alert{border-radius:10px;padding:11px 13px;margin:0 0 16px;font-size:14px;border:1px solid}
.alert.error{background:#fff4f3;border-color:#f3c1bc;color:#8a1c14}.alert.ok{background:#f1fbf5;border-color:#b9e6cc;color:#0f5d3a}.alert.warn{background:#fff9e8;border-color:#f0dca6;color:#6b4a00}
.pill{display:inline-flex;align-items:center;gap:6px;border-radius:999px;padding:3px 9px;font-size:12px;font-weight:700;background:#eef0f3;color:#444}
.pill.ok{background:#e8f7ef;color:var(--ok)}.pill.warn{background:#fff6dd;color:var(--warn)}.pill.bad{background:#fdecea;color:var(--bad)}
.dot{width:7px;height:7px;border-radius:50%;background:currentColor;display:inline-block}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.kv{display:grid;grid-template-columns:130px 1fr;gap:8px 14px;font-size:14px}.kv dt{color:var(--muted)}.kv dd{margin:0;word-break:break-word}
.codebox{position:relative;background:var(--code);color:#e6edf7;border-radius:11px;padding:16px;overflow:auto;font-size:12.5px;line-height:1.55}
.codebox pre{margin:0;white-space:pre-wrap;word-break:break-all;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.copy{position:absolute;top:10px;right:10px;background:#273244;color:#fff;border:1px solid #3a465a;font-size:12px;padding:5px 9px}
.copy:hover{background:#334056}
table{width:100%;border-collapse:collapse;font-size:13.5px}th,td{text-align:left;padding:10px 8px;border-bottom:1px solid var(--line);vertical-align:middle}th{color:var(--muted);font-size:12px;font-weight:600}tr:last-child td{border-bottom:0}
.revoked{opacity:.55}
.footer{color:var(--muted);font-size:12px;margin-top:24px;line-height:1.6}
@media(max-width:640px){.wrap{padding:20px 14px 48px}.card{padding:18px}.hero{padding:26px 18px}.grid{grid-template-columns:1fr}.kv{grid-template-columns:1fr}.between{align-items:stretch}.top{align-items:flex-start;flex-direction:column}}
`;

export function layout(title: string, body: string, nav?: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(title)} · Nova</title>
<style>${CSS}</style>
</head>
<body>
<div class="wrap">
<header class="top">
  <div class="brand"><strong>Nova</strong><span>南京大学统一身份认证 MCP</span></div>
  ${nav ?? ''}
</header>
${body}
<footer class="footer">Nova 只在服务端加密保存南京大学 CASTGC。密码仅用于本次登录，不会写入数据库。</footer>
</div>
</body>
</html>`;
}

export function loginPage(input: LoginPageInput = {}): string {
  const error = input.error
    ? `<div class="alert error" role="alert">${escapeHtml(input.error)}</div>`
    : '';
  const notice = input.notice
    ? `<div class="alert ok" role="status">${escapeHtml(input.notice)}</div>`
    : '';
  return layout(
    '登录',
    `<section class="card hero">
  <h1>登录南京大学，管理 Agent 授权</h1>
  <p class="muted">这个控制台用于查看登录态、校验会话和退出账号。Agent 不需要在这里生成令牌：支持 OAuth 的 Host 配置 <span class="mono">${escapeHtml('https://…/mcp')}</span> 后会自动打开登录和授权页；不支持 OAuth 的 Host 使用 <span class="mono">${escapeHtml('https://…/mcp?session=1')}</span>，再调用 <span class="mono">nju_login</span>。</p>
  ${error}${notice}
  <form method="post" action="/login${input.next ? `?next=${encodeURIComponent(input.next)}` : ''}" autocomplete="on">
    <label for="username">南京大学学号 / 统一身份认证账号</label>
    <input id="username" name="username" type="text" inputmode="text" autocomplete="username" required maxlength="128" value="${escapeHtml(input.username ?? '')}" autofocus>
    <label for="password">密码</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required maxlength="256">
    <div class="row" style="margin-top:18px">
      <button type="submit">登录控制台</button>
      <span class="small muted">密码只用于本次登录，不保存。</span>
    </div>
  </form>
  <p class="small muted" style="margin-top:18px">登录即表示你授权 Nova 代表你访问南京大学统一身份认证会话。可随时在控制台退出，退出会同时清除所有 Agent 的授权。</p>
</section>`,
    `<div class="row"><a class="btn secondary tiny" href="/">MCP 目录</a><a class="btn secondary tiny" href="/docs">文档</a></div>`,
  );
}

export function agentLoginPage(input: AgentLoginPageInput): string {
  const error = input.error
    ? `<div class="alert error" role="alert">${escapeHtml(input.error)}</div>`
    : input.notice
      ? `<div class="alert warn">${escapeHtml(input.notice)}</div>`
      : '';
  const client = input.clientName
    ? `${escapeHtml(input.clientName)}${input.clientVersion ? ` ${escapeHtml(input.clientVersion)}` : ''}`
    : '一个 MCP Agent';
  return layout(
    '授权 Agent 登录',
    `<section class="card hero">
  <h1>授权 ${client} 登录</h1>
  <p class="muted">这个 Agent 正在请求访问你的南京大学统一身份认证会话。登录成功后，只有发起请求的这个 Agent 会与本次登录绑定，授权不会自动发给其他 Agent；不需要复制令牌，也不需要修改 MCP 配置。</p>
  <div class="alert warn"><strong>只打开你自己发起的链接。</strong> 别人转发给你的链接可能把你的账号绑定到对方的 Agent。若不是你刚在 Agent 中调用 <span class="mono">nju_login</span> 得到的链接，请关闭本页。</div>
  ${error}
  <form method="post" action="/agent-login" autocomplete="on">
    <input type="hidden" name="state" value="${escapeHtml(input.state)}">
    <label for="username">南京大学学号 / 统一身份认证账号</label>
    <input id="username" name="username" type="text" inputmode="text" autocomplete="username" required maxlength="128" value="${escapeHtml(input.username ?? '')}" autofocus>
    <label for="password">密码</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required maxlength="256">
    <div class="row" style="margin-top:18px">
      <button type="submit">登录并授权这个 Agent</button>
      <span class="small muted">密码只用于本次登录，不保存。</span>
    </div>
  </form>
  <p class="small muted" style="margin-top:18px">这个链接 10 分钟内有效，且只能使用一次。如果不是你刚刚在 Agent 里发起的登录，请关闭此页面。</p>
</section>`,
  );
}

export function agentLoginSuccessPage(input: {
  displayName: string;
  clientName: string | null;
  portalUrl: string;
}): string {
  const client = input.clientName ? escapeHtml(input.clientName) : '当前 Agent';
  return layout(
    '登录成功',
    `<section class="card hero">
  <span class="pill ok"><span class="dot"></span>已授权</span>
  <h1 style="margin-top:14px">已登录，请回到 ${client}</h1>
  <p class="muted">南京大学会话已经建立，并绑定到你刚才发起请求的 Agent。现在可以关闭这个页面，回到 Agent 继续操作，不需要复制任何令牌。</p>
  <div class="row">
    <a class="btn" href="${escapeHtml(input.portalUrl)}/dashboard">打开 Nova 控制台</a>
  </div>
</section>`,
  );
}

export function agentLoginErrorPage(message: string): string {
  return layout(
    '登录链接失效',
    `<section class="card hero">
  <h1>这个登录链接不可用</h1>
  <p class="muted">${escapeHtml(message)}</p>
  <p class="small muted">请回到发起请求的 Agent，重新调用 <span class="mono">nju_login</span> 获取新的链接。</p>
</section>`,
  );
}

export function dashboardPage(input: DashboardPageInput): string {
  const { report } = input;
  const name = report.user.displayName || report.user.username || 'Nova 用户';
  const nav = `<div class="row"><a class="btn secondary tiny" href="/">MCP 目录</a><a class="btn secondary tiny" href="/docs">文档</a><form method="post" action="/logout"><button class="secondary tiny" type="submit">退出所有授权</button></form></div>`;
  const error = input.error
    ? `<div class="alert error" role="alert">${escapeHtml(input.error)}</div>`
    : '';
  const notice = input.notice
    ? `<div class="alert ok" role="status">${escapeHtml(input.notice)}</div>`
    : '';
  const session = report.session;
  const badge = session ? statusBadge(session.status) : `<span class="pill">未登录</span>`;
  const installationRows = (input.installations ?? [])
    .map(
      (item) =>
        `<tr><td><a href="/apps/${encodeURIComponent(item.slug)}">${escapeHtml(item.name)}</a></td><td>${escapeHtml(item.principalKind === 'agent' ? 'Agent' : 'OAuth')}<br><span class="small muted mono">${escapeHtml(item.principalId)}</span></td><td class="small">${escapeHtml(formatDate(item.installedAt))}</td></tr>`,
    )
    .join('');
  const installationsCard = `<section class="card">
  <div class="between"><div><h2>已安装的 MCP</h2><p class="muted small" style="margin:4px 0 0">授权按 Agent / OAuth 客户端隔离；卸载立即生效。</p></div><a class="btn secondary tiny" href="/">浏览目录</a></div>
  ${installationRows ? `<table style="margin-top:12px"><thead><tr><th>MCP</th><th>客户端</th><th>安装时间</th></tr></thead><tbody>${installationRows}</tbody></table>` : `<p class="muted small" style="margin-top:12px">还没有安装受管 MCP。</p>`}
</section>`;
  const defaultConfig = JSON.stringify(
    { mcpServers: { nova: { type: 'http', url: input.mcpUrl } } },
    null,
    2,
  );
  const sessionCard = session
    ? `<section class="card">
  <div class="between">
    <div><h2>南京大学会话</h2><div class="muted small">${escapeHtml(report.user.username ?? '')}</div></div>
    ${badge}
  </div>
  <dl class="kv" style="margin-top:16px">
    <dt>最近校验</dt><dd>${escapeHtml(formatDate(session.lastVerifiedAt) || '尚未校验')}</dd>
    <dt>登录时间</dt><dd>${escapeHtml(formatDate(session.issuedAt) || '—')}</dd>
    <dt>Cookie 到期</dt><dd>${escapeHtml(formatDate(session.cookieExpiresAt) || '由 CAS 决定')}</dd>
    <dt>已授权 Agent</dt><dd>${report.agentSessionCount} 个</dd>
    <dt>OAuth 客户端</dt><dd>${report.oauthGrantCount} 个</dd>
    ${session.lastErrorMessage ? `<dt>最近错误</dt><dd class="small">${escapeHtml(session.lastErrorMessage)}</dd>` : ''}
  </dl>
  <div class="row" style="margin-top:18px">
    <form method="post" action="/verify"><button class="secondary" type="submit">立即校验</button></form>
    <form method="post" action="/logout"><button class="danger" type="submit">退出并撤销所有授权</button></form>
  </div>
</section>`
    : `<section class="card">
  <div class="between"><div><h2>南京大学会话</h2><p class="muted small" style="margin:4px 0 0">还没有登录记录。</p></div>${badge}</div>
  <div class="row" style="margin-top:16px"><a class="btn" href="/login">去登录</a></div>
</section>`;

  const helpCard = `<section class="card">
  <h2>配置到 Agent</h2>
  <p class="muted small">Nova 兼容 Streamable HTTP。新 Agent 只需要 URL，不需要令牌：配置后调用 <span class="mono">nju_login</span>，在浏览器中登录一次，当前 Agent 就会自动获得授权。</p>
  <div class="codebox" style="margin-top:14px">
    <button class="copy" type="button" data-copy data-copy-label="复制 JSON">复制 JSON</button>
    <pre>${escapeHtml(defaultConfig || '当前未启用 HTTP 传输')}</pre>
  </div>
  <p class="small muted" style="margin:12px 0 0">OAuth Host 会自动打开授权页；不支持 OAuth 的 Host 可在 URL 后加 <span class="mono">?session=1</span>，再用 <span class="mono">nju_login</span> 完成浏览器登录。两种方式都不需要手动复制令牌。</p>
</section>`;

  return layout(
    '控制台',
    `${error}${notice}
<div class="between" style="margin-bottom:18px">
  <div><h1 style="margin:0">你好，${escapeHtml(name)}</h1><p class="muted" style="margin:4px 0 0">一个账号，一个南京大学会话，多个 Agent 连接。</p></div>
  ${badge}
</div>
${sessionCard}
${installationsCard}
${helpCard}`,
    nav,
  ).replace('</body>', `<script>
document.querySelectorAll('[data-copy]').forEach(function(button){
  button.addEventListener('click', function(){
    var box = button.closest('.codebox');
    var code = box && box.querySelector('pre');
    if (!code) return;
    var label = button.getAttribute('data-copy-label') || '复制';
    navigator.clipboard.writeText(code.innerText).then(function(){
      button.textContent = '已复制';
      setTimeout(function(){ button.textContent = label; }, 1600);
    }).catch(function(){ button.textContent = '请手动选择'; });
  });
});
</script>
</body>`);
}

export function homePage(input: HomePageInput): string {
  const nav = input.loggedIn
    ? `<div class="row"><a class="btn secondary" href="/docs">开发者文档</a><a class="btn" href="/dashboard">控制台</a></div>`
    : `<div class="row"><a class="btn secondary" href="/docs">开发者文档</a><a class="btn" href="/login">登录</a></div>`;
  const basePath = managedBasePath(input.mcpUrl);
  const displayHost = new URL(input.mcpUrl).host;
  const cards = input.catalog.length
    ? `<div class="grid">${input.catalog.map((mcp) => mcpCard(mcp, input.loggedIn, basePath)).join('')}</div>`
    : `<div class="alert warn">还没有已发布的受管 MCP。管理员注册后，这里会自动出现。</div>`;
  return layout(
    '受管 MCP',
    `<section class="card hero">
  <span class="pill ok"><span class="dot"></span>Nova MCP Proxy</span>
  <h1 style="margin-top:14px">南京大学身份，安全地交给每个 MCP</h1>
  <p class="muted">Nova 是 <span class="mono">${escapeHtml(displayHost)}</span> 的受管 MCP 网关。每个下游 MCP 使用独立路径 <span class="mono">${escapeHtml(basePath)}/&lt;slug&gt;</span>；用户按 Agent 或 OAuth 客户端单独安装，卸载后立即断开访问。下游只会收到短期 Ed25519 身份断言，永远拿不到 CASTGC、密码或门户 Cookie。</p>
  <div class="row"><a class="btn" href="${input.loggedIn ? '/dashboard' : '/login'}">${input.loggedIn ? '管理我的授权' : '登录并安装'}</a><a class="btn secondary" href="/docs">阅读接入文档</a></div>
</section>
${cards}
<section class="card">
  <div class="between"><div><h2>给开发者</h2><p class="muted small" style="margin:4px 0 0">下游 MCP 不需要自己实现南京大学登录。校验 Nova 的 JWKS，读取 Bearer 断言即可。</p></div><a class="btn secondary" href="/docs">查看文档</a></div>
</section>`,
    nav,
  );
}

function mcpCard(mcp: ManagedMcpPublicView, loggedIn: boolean, basePath: string): string {
  const scopes = mcp.allowedScopes.length
    ? mcp.allowedScopes.map((scope) => `<span class="pill">${escapeHtml(scope)}</span>`).join(' ')
    : `<span class="muted small">无额外 scope</span>`;
  const attributes = Object.entries(mcp.requiredAttributes);
  const policy = attributes.length
    ? `<div class="small muted" style="margin-top:8px">身份属性要求：${attributes
        .map(([key, values]) => `${escapeHtml(key)}=${escapeHtml(values.join(' / '))}`)
        .join('；')}</div>`
    : '';
  return `<article class="card">
  <div class="between">
    <div><h2>${escapeHtml(mcp.name)}</h2><div class="small muted mono">${escapeHtml(basePath)}/${escapeHtml(mcp.slug)}</div></div>
    <span class="pill">${escapeHtml(mcp.audience)}</span>
  </div>
  <p class="muted small" style="margin:12px 0">${escapeHtml(mcp.description)}</p>
  <div class="row">${scopes}</div>
  ${policy}
  <div class="row" style="margin-top:16px"><a class="btn secondary" href="${loggedIn ? `/apps/${encodeURIComponent(mcp.slug)}` : `/login?next=${encodeURIComponent(`/apps/${mcp.slug}`)}`}">${loggedIn ? '安装到客户端' : '登录后安装'}</a></div>
</article>`;
}

export function docsPage(input: { mcpUrl: string; catalog: ManagedMcpPublicView[] }): string {
  const base = new URL(input.mcpUrl).origin;
  const basePath = managedBasePath(input.mcpUrl);
  const example = input.catalog[0];
  const exampleSlug = example?.slug ?? 'calendar';
  const exampleAudience = example?.audience ?? 'calendar';
  const exampleScope = example?.allowedScopes[0] ?? '';
  const scopeCheck = exampleScope
    ? `\nif (!String(payload.scope ?? "").split(" ").includes(${JSON.stringify(exampleScope)})) {\n  throw new Error("forbidden");\n}`
    : '';
  const config = JSON.stringify(
    {
      mcpServers: {
        [exampleSlug]: { type: 'http', url: `${base}${basePath}/${exampleSlug}` },
      },
    },
    null,
    2,
  );
  return layout(
    '开发者文档',
    `<section class="card hero">
  <span class="pill">Developer</span>
  <h1 style="margin-top:14px">把受管 MCP 接到 Nova</h1>
  <p class="muted">Nova 作为外部 MCP 代理，为每个下游提供独立路径、OAuth 授权、按 Agent 隔离的安装关系和短期身份断言。下游服务只验证 JWT，不接触南京大学凭据。</p>
  <nav class="row"><a class="btn secondary" href="#endpoint">端点</a><a class="btn secondary" href="#identity">身份断言</a><a class="btn secondary" href="#install">安装与撤销</a><a class="btn secondary" href="/">返回目录</a></nav>
</section>

<section class="card" id="endpoint">
  <h2>1. 端点</h2>
  <p class="muted small">每个受管 MCP 有独立路径。客户端先使用 OAuth 访问该路径，Nova 校验安装关系后再转发到注册的上游 URL。</p>
  <dl class="kv">
    <dt>受管 MCP</dt><dd><span class="mono">${escapeHtml(base)}${escapeHtml(basePath)}/&lt;slug&gt;</span></dd>
    <dt>OAuth 元数据</dt><dd><span class="mono">${escapeHtml(base)}/.well-known/oauth-authorization-server</span></dd>
    <dt>JWKS</dt><dd><span class="mono">${escapeHtml(base)}/.well-known/nova-jwks.json</span></dd>
    <dt>身份断言</dt><dd>网关在上游请求中注入 <span class="mono">Authorization: Bearer &lt;JWT&gt;</span> 与 <span class="mono">X-Nova-MCP-Slug</span>。客户端原始的 OAuth token、Cookie、CASTGC 都不会转发。</dd>
  </dl>
  <div class="codebox" style="margin-top:14px"><button class="copy" type="button" data-copy>复制 JSON</button><pre>${escapeHtml(config)}</pre></div>
</section>

<section class="card" id="identity">
  <h2>2. 验证身份断言</h2>
  <p class="muted small">断言使用 Ed25519（<span class="mono">EdDSA</span>），有效期由调用方指定，最长 1 小时；默认 5 分钟。下游必须校验签名、<span class="mono">iss</span>、<span class="mono">aud</span>、<span class="mono">exp</span> 和 <span class="mono">scope</span>，不要只解码 payload。</p>
  <dl class="kv">
    <dt>iss</dt><dd>Nova 公共地址（<span class="mono">${escapeHtml(base)}</span>）</dd>
    <dt>sub</dt><dd>Nova 用户 ID，稳定但不可反查</dd>
    <dt>aud</dt><dd>该 MCP 注册时配置的 audience</dd>
    <dt>agent_id</dt><dd>持久 Agent ID；OAuth 客户端为 <span class="mono">oauth:&lt;client_id&gt;</span>。同一用户的不同 Agent 不会共享授权</dd>
    <dt>scope</dt><dd>空格分隔；是管理员允许的 scope 与该客户端安装 scope 交集的子集，调用方可以请求更窄的集合</dd>
    <dt>nju_sub</dt><dd>南京大学统一身份认证账号</dd>
    <dt>nju.auth_time / acr</dt><dd>南京大学登录时间与认证上下文</dd>
  </dl>
  <p class="small muted">Agent 也可在 Nova 的 MCP 工具中调用 <span class="mono">nova_identity_assertion</span>，但它只能为已注册且已安装的 audience 签发断言，不能指定任意受众或越权 scope。</p>
  <div class="codebox" style="margin-top:14px"><pre>${escapeHtml(`// 下游伪代码，使用 jose
import { importJWK, jwtVerify } from "jose";

const jwks = await fetch("${base}/.well-known/nova-jwks.json").then((r) => r.json());
const { payload } = await jwtVerify(
  bearer,
  async (header) => {
    const jwk = jwks.keys.find((key) => key.kid === header.kid);
    if (!jwk) throw new Error("unknown kid");
    return importJWK(jwk, "EdDSA");
  },
  { issuer: "${base}", audience: ${JSON.stringify(exampleAudience)} },
);${scopeCheck}`)}</pre></div>
</section>

<section class="card" id="install">
  <h2>3. 安装、授权与撤销</h2>
  <p class="muted small">授权按客户端隔离：同一个用户可以把 <span class="mono">${escapeHtml(exampleSlug)}</span> 安装给 Agent A，而不安装给 Agent B。网关上每个请求都会重新检查安装记录和账号身份属性。</p>
  <ol class="stack small muted" style="padding-left:20px">
    <li>用户在门户首页选择 MCP，安装到某个持久 Agent 或 OAuth 客户端。</li>
    <li>客户端发起 OAuth；Nova 将 OAuth 客户端作为独立 principal，不使用账号级共享权限。</li>
    <li>网关校验 NJU 会话、身份属性、安装关系和 scope 后，签发短期断言并转发。</li>
    <li>用户点击卸载：安装记录立即失效，网关同时删除该用户在该 MCP 上属于这个 principal 的代理会话；下一次请求返回 403。</li>
  </ol>
  <p class="small muted">管理员通过 <span class="mono">npm run mcp:register -- --slug ...</span> 注册或更新受管 MCP。注册信息只进入数据库，不需要修改网关代码。</p>
</section>`,
    `<div class="row"><a class="btn secondary" href="/">目录</a><a class="btn" href="/dashboard">控制台</a></div>`,
  ).replace('</body>', `<script>
document.querySelectorAll('[data-copy]').forEach(function(button){
  button.addEventListener('click', function(){
    var box = button.closest('.codebox');
    var code = box && box.querySelector('pre');
    if (!code) return;
    navigator.clipboard.writeText(code.innerText).then(function(){
      button.textContent = '已复制'; setTimeout(function(){ button.textContent = '复制'; }, 1600);
    }).catch(function(){ button.textContent = '请手动选择'; });
  });
});
</script>
</body>`);
}

export function appsPage(input: AppsPageInput): string {
  const basePath = managedBasePath(input.mcpUrl);
  const installed = input.installations.filter((item) => item.slug === input.mcp.slug);
  const installedByPrincipal = new Map(
    installed.map((item) => [`${item.principalKind}:${item.principalId}`, item]),
  );
  const options = input.principals.length
    ? input.principals
        .map((principal) => {
          const key = `${principal.kind}:${principal.id}`;
          const already = installedByPrincipal.get(key);
          return `<label class="principal">
  <input type="radio" name="principal" value="${escapeHtml(key)}" ${already ? 'checked' : ''}>
  <span><strong>${escapeHtml(principal.name)}</strong><br><span class="small muted">${escapeHtml(principal.detail ?? principal.kind)} · <span class="mono">${escapeHtml(principal.id)}</span></span></span>
  ${already ? `<span class="pill ok">已安装</span>` : ''}
</label>`;
        })
        .join('')
    : `<div class="alert warn">还没有可安装的客户端。请先在一个 Agent 中调用 <span class="mono">nju_login</span> 完成登录，或让支持 OAuth 的客户端访问一次 Nova。每个 Agent 会成为一个独立的授权主体。</div>`;
  const rows = installed.length
    ? `<table><thead><tr><th>客户端</th><th>Scope</th><th>安装时间</th><th></th></tr></thead><tbody>${installed
        .map((item) => {
          const principal = input.principals.find(
            (candidate) =>
              candidate.kind === item.principalKind && candidate.id === item.principalId,
          );
          const label = principal?.name ?? item.principalId;
          return `<tr><td>${escapeHtml(label)}<br><span class="small muted mono">${escapeHtml(item.principalId)}</span></td><td>${escapeHtml(item.scopes.join(' ') || '—')}</td><td class="small">${escapeHtml(formatDate(item.installedAt))}</td><td><form method="post" action="/apps/${encodeURIComponent(input.mcp.slug)}/uninstall"><input type="hidden" name="principal" value="${escapeHtml(`${item.principalKind}:${item.principalId}`)}"><button class="danger tiny" type="submit">卸载</button></form></td></tr>`;
        })
        .join('')}</tbody></table>`
    : `<p class="muted small">还没有客户端安装这个 MCP。</p>`;
  const alert = input.error
    ? `<div class="alert error" role="alert">${escapeHtml(input.error)}</div>`
    : input.notice
      ? `<div class="alert ok" role="status">${escapeHtml(input.notice)}</div>`
      : '';
  return layout(
    input.mcp.name,
    `<p class="small"><a href="/">← 返回 MCP 目录</a></p>
<section class="card hero">
  <div class="between"><div><span class="pill">${escapeHtml(input.mcp.audience)}</span><h1 style="margin-top:12px">${escapeHtml(input.mcp.name)}</h1><div class="mono small muted">${escapeHtml(basePath)}/${escapeHtml(input.mcp.slug)}</div></div></div>
  <p class="muted" style="margin-top:14px">${escapeHtml(input.mcp.description)}</p>
  <div class="row">${input.mcp.allowedScopes.map((scope) => `<span class="pill">${escapeHtml(scope)}</span>`).join(' ') || '<span class="muted small">无额外 scope</span>'}</div>
</section>
${alert}
<section class="card">
  <h2>安装到客户端</h2>
  <p class="muted small">授权只对所选 Agent 或 OAuth 客户端生效，不会自动共享给其他客户端。卸载会立即撤销网关访问。</p>
  <form method="post" action="/apps/${encodeURIComponent(input.mcp.slug)}/install">
    <div class="stack" style="margin-top:14px">${options}</div>
    <div class="row" style="margin-top:18px"><button type="submit" ${input.principals.length ? '' : 'disabled'}>安装 / 更新授权</button></div>
  </form>
</section>
<section class="card">
  <h2>已安装客户端</h2>
  <div style="margin-top:12px">${rows}</div>
</section>`,
    `<div class="row"><a class="btn secondary" href="/">目录</a><a class="btn" href="/dashboard">控制台</a></div>`,
  ).replace('</body>', `<style>
.principal{display:flex;gap:12px;align-items:center;border:1px solid var(--line);border-radius:11px;padding:12px 14px;margin:0;font-weight:400;cursor:pointer}
.principal input{margin:0}.principal span{flex:1}
</style>
</body>`);
}

export function errorPage(status: number, message: string): string {
  return layout(
    String(status),
    `<section class="card hero"><h1>${status}</h1><p class="muted">${escapeHtml(message)}</p><a class="btn" href="/">返回首页</a></section>`,
  );
}

function statusBadge(status: string): string {
  const map: Record<string, [string, string]> = {
    active: ['有效', 'ok'],
    expired: ['待校验', 'warn'],
    invalid: ['已失效', 'bad'],
    logged_out: ['已退出', 'bad'],
    superseded: ['已被替代', 'bad'],
  };
  const [label, tone] = map[status] ?? [status, ''];
  return `<span class="pill ${tone}"><span class="dot"></span>${escapeHtml(label)}</span>`;
}

function formatDate(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Shanghai',
  }).format(date);
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Public managed-MCP base path, derived from the configured endpoint instead of
 * assuming `/mcp`. A trailing slash is stripped so cards never render `//slug`.
 */
function managedBasePath(mcpUrl: string): string {
  return new URL(mcpUrl).pathname.replace(/\/+$/, '');
}
