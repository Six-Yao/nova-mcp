import {
  escapeHtml,
  FILE_DELIVERY_SCOPE,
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
  <p class="lead">凭据用于南京大学统一身份认证，并在本次请求中开通个人 Box 文件交付。密码和 Box 临时账号凭证只在请求内存中使用；Box 开通失败不影响登录。</p>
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
  const requestsFileDelivery = (input.params.scope ?? "")
    .split(/\s+/)
    .includes(FILE_DELIVERY_SCOPE);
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
    ${requestsFileDelivery ? notice("该客户端可以把文件写入你的个人 Box 专用资料库，并让本地 Agent 通过单文件下载链接获取；Nova 不保存文件正文。", "info") : ""}
    <div class="consent-actions">
      <button type="submit" name="decision" value="allow">允许授权</button>
      <button type="submit" name="decision" value="deny" class="secondary">取消</button>
    </div>
  </form>
</div>`,
    { title: "授权", user: input.user },
  );
}
