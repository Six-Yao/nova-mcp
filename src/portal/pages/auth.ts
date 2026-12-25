import {
  escapeHtml,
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
    </div>
    <p class="consent-note">Nova 会在 NJU Box 为你注册一个独立的文件库，用于文件下载。</p>
    <div class="consent-actions">
      <button type="submit" name="decision" value="allow">允许授权</button>
      <button type="submit" name="decision" value="deny" class="secondary">取消</button>
    </div>
  </form>
</div>`,
    { title: "授权", user: input.user },
  );
}
