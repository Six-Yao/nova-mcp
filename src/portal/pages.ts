import type { StatusReport } from '../auth/api.js';

export interface LoginPageInput {
  error?: string;
  notice?: string;
  username?: string;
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
    : input.notice
      ? `<div class="alert warn">${escapeHtml(input.notice)}</div>`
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
  <form method="post" action="/login" autocomplete="on">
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
  const nav = `<form method="post" action="/logout"><button class="secondary tiny" type="submit">退出所有授权</button></form>`;
  const error = input.error
    ? `<div class="alert error" role="alert">${escapeHtml(input.error)}</div>`
    : input.notice
      ? `<div class="alert warn">${escapeHtml(input.notice)}</div>`
      : '';
  const notice = input.notice
    ? `<div class="alert ok" role="status">${escapeHtml(input.notice)}</div>`
    : '';
  const session = report.session;
  const badge = session ? statusBadge(session.status) : `<span class="pill">未登录</span>`;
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
