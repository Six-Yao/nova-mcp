import {
  BROWSER_SCOPE,
  escapeHtml,
  parseScopes,
  type OAuthClient,
} from "../../core/api.js";
import { notice } from "../components.js";
import { heroMark, layout, type PageUser } from "../layout.js";

function defaultDeviceLabel(clientName: string): string {
  return Array.from(clientName.replace(/\s+/g, " ").trim())
    .slice(0, 80)
    .join("");
}

export function renderLogin(
  returnTo: string,
  state: string,
  error?: string,
): string {
  return layout(
    `<div class="auth-wrap">
  <h1>登录 Nova</h1>
  <p class="lead">凭据只用于南京大学统一身份认证。Nova 保存加密后的会话凭据，不会把它交给下游。</p>
  ${error ? notice(error, "error") : ""}
  <form method="post" action="/login" class="form-card">
    <input type="hidden" name="returnTo" value="${escapeHtml(returnTo)}">
    <input type="hidden" name="state" value="${escapeHtml(state)}">
    <label for="username">学号 / 工号</label>
    <input id="username" name="username" autocomplete="username" required autofocus>
    <label for="password">密码</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required>
    <div class="form-actions"><button type="submit">登录</button><a href="/">返回首页</a></div>
  </form>
</div>`,
    { title: "登录", activeNav: "login" },
  );
}

export interface ConsentPageInput {
  user: PageUser;
  client: OAuthClient;
  params: Record<string, string>;
  error?: string;
}

export function renderConsent(input: ConsentPageInput): string {
  const browserRisk = parseScopes(input.params.scope).includes(BROWSER_SCOPE);
  const hidden = Object.entries(input.params)
    .map(
      ([key, value]) =>
        `<input type="hidden" name="${escapeHtml(key)}" value="${escapeHtml(value)}">`,
    )
    .join("");
  return layout(
    `<div class="consent-wrap">
  <form method="post" action="/oauth/authorize" class="form-card consent">
    ${hidden}
    <div class="consent-mark">${heroMark()}</div>
    <p class="consent-label">授权请求</p>
    <h1>${escapeHtml(input.client.clientName)}</h1>
    <p class="lead">请求使用你的南京大学身份连接 Nova。</p>
    ${input.error ? notice(input.error, "error") : ""}
    <div class="field">
      <label for="device_label">设备备注</label>
      <input id="device_label" name="device_label" value="${escapeHtml(defaultDeviceLabel(input.client.clientName))}" maxlength="80">
      <p class="field-note">用于在控制台区分同名客户端、设备或工作区。</p>
    </div>
    <p class="muted small">授权后，该客户端只能使用你已安装的 MCP。你可以随时在控制台撤销授权。</p>
    ${
      browserRisk
        ? `${notice("该客户端正在申请浏览器交互能力。授权期间，它的浏览器提供者可在无需逐次确认的情况下使用你的南大登录态访问公网 CAS 站点，并可操作网页、提交表单或修改网站数据。请只授权你信任的客户端。", "warn")}
    <label style="display:flex;gap:10px;align-items:flex-start"><input type="checkbox" name="risk_ack" value="1" required> 我理解该 MCP 可在无需逐次确认的情况下复用我的南大登录态并修改网站数据。</label>`
        : ""
    }
    <div class="consent-actions">
      <button type="submit" name="decision" value="allow">允许授权</button>
      <button type="submit" name="decision" value="deny" class="secondary">取消</button>
    </div>
  </form>
</div>`,
    { title: "授权", user: input.user },
  );
}
