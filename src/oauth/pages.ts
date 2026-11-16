import { escapeHtml, layout } from '../portal/api.js';

export interface OAuthLoginPageInput {
  authorizeUrl: string;
  clientName: string | null;
  clientId: string;
  error?: string;
  notice?: string;
  username?: string;
}

/** Login page shown inside an OAuth authorization request. */
export function oauthLoginPage(input: OAuthLoginPageInput): string {
  const error = input.error
    ? `<div class="alert error" role="alert">${escapeHtml(input.error)}</div>`
    : input.notice
      ? `<div class="alert warn">${escapeHtml(input.notice)}</div>`
      : '';
  const client = input.clientName || input.clientId;
  return layout(
    '登录并授权',
    `<section class="card hero">
  <span class="pill warn"><span class="dot"></span>OAuth 授权请求</span>
  <h1 style="margin-top:14px">登录南京大学，授权 ${escapeHtml(client)}</h1>
  <p class="muted">这个 MCP 客户端正在请求访问你的南京大学统一身份认证会话。登录成功后还需要你确认一次授权；密码只用于本次登录，不会保存。</p>
  ${error}
  <form method="post" action="/oauth/login" autocomplete="on">
    <input type="hidden" name="authorize_url" value="${escapeHtml(input.authorizeUrl)}">
    <label for="username">南京大学学号 / 统一身份认证账号</label>
    <input id="username" name="username" type="text" inputmode="text" autocomplete="username" required maxlength="128" value="${escapeHtml(input.username ?? '')}" autofocus>
    <label for="password">密码</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required maxlength="256">
    <div class="row" style="margin-top:18px">
      <button type="submit">登录并继续授权</button>
      <span class="small muted">密码只用于本次登录，不保存。</span>
    </div>
  </form>
  <p class="small muted" style="margin-top:18px">如果不是你刚刚在 MCP 客户端中发起的连接，请关闭本页。</p>
</section>`,
  );
}

export interface OAuthConsentPageInput {
  clientName: string;
  clientId: string;
  redirectUri: string;
  scopes: string[];
  fields: Record<string, string>;
}

/** Explicit consent screen; no authorization code is issued before it is shown. */
export function oauthConsentPage(input: OAuthConsentPageInput): string {
  const hidden = Object.entries(input.fields)
    .map(
      ([name, value]) =>
        `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`,
    )
    .join('\n    ');
  const scopes = input.scopes.length > 0
    ? input.scopes.map((scope) => `<li><span class="mono">${escapeHtml(scope)}</span></li>`).join('')
    : '<li>访问 Nova MCP 工具</li>';
  let redirectHost = '';
  try {
    redirectHost = new URL(input.redirectUri).host;
  } catch {
    redirectHost = input.redirectUri;
  }
  return layout(
    '确认 OAuth 授权',
    `<section class="card hero">
  <span class="pill warn"><span class="dot"></span>等待确认</span>
  <h1 style="margin-top:14px">允许 ${escapeHtml(input.clientName)} 访问？</h1>
  <p class="muted">这个客户端将通过 Nova 使用你的南京大学统一身份认证会话。授权后它会获得一个只能访问 Nova MCP 的令牌；你可以随时在控制台退出所有授权。</p>
  <div class="alert warn"><strong>只允许你刚刚导入或发起的客户端。</strong> 如果这个名称、地址或权限不是你预期的，请拒绝。</div>
  <dl class="kv">
    <dt>客户端</dt><dd>${escapeHtml(input.clientName)} <span class="mono small muted">${escapeHtml(input.clientId)}</span></dd>
    <dt>回调地址</dt><dd class="mono">${escapeHtml(redirectHost || input.redirectUri)}</dd>
    <dt>权限</dt><dd><ul style="margin:0;padding-left:18px">${scopes}</ul></dd>
  </dl>
  <form method="post" action="/authorize">
    ${hidden}
    <div class="row" style="margin-top:20px">
      <button type="submit" name="decision" value="allow">允许访问</button>
      <button class="secondary" type="submit" name="decision" value="deny">拒绝</button>
    </div>
  </form>
</section>`,
  );
}
