import { escapeHtml, NOVA_VERSION, type User } from "../core/api.js";

export interface PageUser {
  user: User;
  njuSessionActive: boolean;
}

export type NavKey = "home" | "dashboard" | "docs" | "login";

export interface LayoutOptions {
  title: string;
  user?: PageUser | null;
  activeNav?: NavKey;
  width?: "page" | "dashboard" | "docs";
}

const STYLE = `
:root{
  color-scheme:light dark;
  --content-max:1160px;
  --gutter:24px;
  --brand:#2457d6;
  --brand-strong:#173ea8;
  --brand-soft:#eaf0ff;
  --ink:#172033;
  --ink-soft:#334155;
  --muted:#64748b;
  --line:#e2e8f0;
  --line-strong:#cbd5e1;
  --bg:#f7f9fc;
  --surface:#ffffff;
  --surface-soft:#f2f5fa;
  --code:#f3f6fb;
  --ok:#0b7a53;
  --ok-soft:#e8f7f0;
  --danger:#b42318;
  --danger-soft:#fdf0ee;
  --warn:#8a4b08;
  --warn-soft:#fff7e8;
  --shadow:0 18px 60px rgba(23,32,51,.08);
  --shadow-soft:0 10px 30px rgba(23,32,51,.06);
}
@media (prefers-color-scheme:dark){
  :root{
    --brand:#8da9ff;
    --brand-strong:#b8c8ff;
    --brand-soft:#1c2a4a;
    --ink:#edf2fb;
    --ink-soft:#cbd5e1;
    --muted:#94a3b8;
    --line:#263244;
    --line-strong:#3a4a61;
    --bg:#0d1420;
    --surface:#131c2b;
    --surface-soft:#182335;
    --code:#182335;
    --ok:#69d6aa;
    --ok-soft:#102b22;
    --danger:#ff9b93;
    --danger-soft:#311a1a;
    --warn:#f0c17c;
    --warn-soft:#2b2213;
    --shadow:0 18px 60px rgba(0,0,0,.28);
    --shadow-soft:0 10px 30px rgba(0,0,0,.18);
  }
}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{
  margin:0;
  background:var(--bg);
  color:var(--ink);
  font:16px/1.7 ui-sans-serif,system-ui,-apple-system,"Segoe UI","Noto Sans SC",sans-serif;
  -webkit-font-smoothing:antialiased;
}
a{color:var(--brand);text-decoration:none}
a:hover{text-decoration:underline;text-underline-offset:3px}
button,a,select,input,summary{outline:none}
:focus-visible{outline:2px solid var(--brand);outline-offset:3px}
.skip-link{position:absolute;left:16px;top:-60px;z-index:20;background:var(--surface);padding:10px 14px;border-radius:10px;box-shadow:var(--shadow)}
.skip-link:focus{top:12px}
.site-header{position:sticky;top:0;z-index:10;background:color-mix(in srgb,var(--bg) 92%,transparent);backdrop-filter:blur(14px);border-bottom:1px solid var(--line)}
.site-nav{max-width:var(--content-max);height:60px;margin:0 auto;padding:0 var(--gutter);display:flex;align-items:center;gap:22px}
.brand{display:inline-flex;align-items:center;gap:9px;color:var(--ink);font-weight:760;letter-spacing:.01em}
.brand:hover{text-decoration:none}
.brand-mark{width:26px;height:26px;color:var(--brand)}
.nav-links{display:flex;align-items:center;gap:4px;margin-left:8px}
.nav-links a{padding:7px 11px;border-radius:9px;color:var(--ink-soft);font-size:14px;font-weight:600}
.nav-links a:hover{background:var(--surface-soft);text-decoration:none}
.nav-links a.active{background:var(--brand-soft);color:var(--brand)}
.nav-actions{display:flex;align-items:center;gap:10px;margin-left:auto}
.nav-actions a.external{display:inline-flex;align-items:center;gap:5px;padding:7px 4px;color:var(--muted);font-size:14px;font-weight:600}
.nav-actions a.external:hover{color:var(--brand);text-decoration:none}
.nav-actions a.external svg{width:13px;height:13px}
.account-link{padding:7px 12px;border:1px solid var(--line-strong);border-radius:999px;color:var(--ink-soft);font-size:14px;font-weight:650}
.account-link:hover{text-decoration:none;border-color:var(--brand);color:var(--brand)}
main{max-width:var(--content-max);margin:0 auto;padding:48px var(--gutter) 88px}
main.dashboard{max-width:var(--content-max)}
main.docs{max-width:var(--content-max)}
h1,h2,h3,h4{color:var(--ink);line-height:1.3;margin:0}
h1{font-size:clamp(30px,4vw,42px);letter-spacing:-.025em}
h2{font-size:24px;letter-spacing:-.012em;margin-top:44px}
h3{font-size:18px}
h4{font-size:16px}
p{margin:12px 0}
.lead{font-size:18px;line-height:1.75;color:var(--muted);max-width:760px}
.muted{color:var(--muted)}
.small{font-size:13px;line-height:1.6}
.section-head{display:flex;align-items:flex-end;justify-content:space-between;gap:20px;margin:52px 0 16px;padding-bottom:12px;border-bottom:1px solid var(--line)}
.section-head h2{margin:0}
.section-head p{margin:0;max-width:520px;text-align:right;color:var(--muted);font-size:14px}
.row{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.spread{display:flex;align-items:flex-start;justify-content:space-between;gap:18px;flex-wrap:wrap}
.stack{display:grid;gap:16px}
.button,button{
  display:inline-flex;align-items:center;justify-content:center;gap:8px;
  min-height:36px;padding:7px 13px;border:1px solid transparent;border-radius:8px;
  background:var(--brand);color:#fff;font:inherit;font-size:14px;font-weight:650;
  cursor:pointer;text-decoration:none;white-space:nowrap;
}
.button:hover,button:hover{background:var(--brand-strong);text-decoration:none}
button.secondary,.button.secondary{background:var(--surface);color:var(--ink-soft);border-color:var(--line-strong)}
button.secondary:hover,.button.secondary:hover{background:var(--surface-soft);color:var(--ink)}
button.danger{background:transparent;color:var(--danger);border-color:color-mix(in srgb,var(--danger) 34%,var(--line))}
button.danger:hover{background:var(--danger-soft)}
button.quiet{background:transparent;color:var(--brand);border-color:transparent;padding-inline:6px}
button.quiet:hover{background:var(--brand-soft)}
button.text-danger{min-height:32px;padding:5px 7px;background:transparent;border-color:transparent;color:var(--danger)}
button.text-danger:hover{background:var(--danger-soft);color:var(--danger)}
.text-link{font-weight:650;white-space:nowrap}
.text-link::after{content:" →";font-weight:500}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.hero{position:relative;padding:0 0 36px;text-align:center}
.hero-mark{width:58px;height:58px;margin:0 auto 18px;color:var(--brand)}
.hero-kicker{margin:0 0 10px;color:var(--brand);font-size:13px;font-weight:760;letter-spacing:.12em;text-transform:uppercase}
.hero h1{max-width:780px;margin:0 auto}
.hero .lead{margin:18px auto 0}
.hero-actions{display:flex;justify-content:center;gap:12px;flex-wrap:wrap;margin-top:28px}
.hero-code{max-width:640px;margin:34px auto 0;text-align:left}
.hero-code-label{padding:0 4px 8px;color:var(--muted);font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase}
.hero-code pre{margin:0;background:var(--code)}
.app-list{border-top:1px solid var(--line)}
.app-row{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:20px 4px;border-bottom:1px solid var(--line)}
.app-row:hover{background:linear-gradient(90deg,var(--surface),transparent)}
.app-row h3{margin:0 0 4px;font-size:17px}
.app-row p{margin:0;color:var(--muted);font-size:14px;max-width:720px}
.app-row .arrow{flex:0 0 auto;width:20px;height:20px;color:var(--muted)}
.app-row:hover .arrow{color:var(--brand)}
.card{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:24px}
.notice{margin:20px 0;padding:16px 18px;border-radius:14px;background:var(--brand-soft);color:var(--ink)}
.notice strong{display:block;margin-bottom:3px}
.notice.error{background:var(--danger-soft);color:var(--ink)}
.notice.warn{background:var(--warn-soft)}
.notice.ok{background:var(--ok-soft)}
.tag{display:inline-flex;align-items:center;gap:6px;padding:2px 9px;border-radius:999px;background:var(--surface-soft);color:var(--muted);font-size:12px;font-weight:650;white-space:nowrap}
.tag.ok{background:var(--ok-soft);color:var(--ok)}
.tag.bad{background:var(--danger-soft);color:var(--danger)}
.tag::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.identity{display:flex;align-items:center;justify-content:space-between;gap:18px;padding:15px 0;border-bottom:1px solid var(--line)}
.identity:last-child{border-bottom:0}
.identity strong{display:block;font-size:15px}
.identity span{display:block;color:var(--muted);font-size:13px}
.empty-hint{margin:16px 0;color:var(--muted)}
form.inline{display:inline}
label{display:block;margin:14px 0 6px;font-size:14px;font-weight:680}
input,select{width:100%;min-height:42px;padding:9px 12px;border:1px solid var(--line-strong);border-radius:10px;background:var(--surface);color:var(--ink);font:inherit}
select{cursor:pointer}
.field-note{margin:6px 0 0;color:var(--muted);font-size:12px}
.form-card{background:var(--surface);border:1px solid var(--line);border-radius:18px;padding:28px;box-shadow:var(--shadow)}
.form-actions{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:22px}
code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.9em}
pre{margin:18px 0;padding:20px 22px;overflow:auto;border-radius:16px;background:var(--code);color:var(--ink-soft);line-height:1.65}
pre code{font-size:13px}
.code-card{background:var(--surface);border:1px solid var(--line);border-radius:18px;overflow:hidden}
.code-card .code-label{padding:13px 18px;border-bottom:1px solid var(--line);color:var(--muted);font-size:12px;font-weight:720;letter-spacing:.08em;text-transform:uppercase}
.code-card pre{margin:0;border-radius:0;background:transparent}
table{width:100%;border-collapse:collapse;margin:18px 0;font-size:14px}
th,td{padding:12px 10px;text-align:left;vertical-align:top;border-bottom:1px solid var(--line)}
th{color:var(--muted);font-size:12px;font-weight:720;letter-spacing:.04em;text-transform:uppercase}
tbody tr:hover{background:var(--surface-soft)}
.doc-index{list-style:none;margin:28px 0 0;padding:0;border-top:1px solid var(--line)}
.doc-index li{border-bottom:1px solid var(--line)}
.doc-index a{display:block;padding:18px 4px}
.doc-index a:hover{background:var(--surface);text-decoration:none}
.doc-index strong{display:block;font-size:17px;color:var(--ink)}
.doc-index span{display:block;color:var(--muted);font-size:14px;margin-top:3px}
.docs-side-note{padding-top:12px;border-top:1px solid var(--line)}
.docs-shell{display:grid;grid-template-columns:200px minmax(0,1fr) 160px;gap:clamp(24px,3.2vw,40px);align-items:start}
.docs-nav,.docs-toc{position:sticky;top:86px;font-size:14px}
.docs-nav{padding-right:16px;border-right:1px solid var(--line)}
.docs-nav-desktop{max-height:calc(100vh - 110px);overflow-y:auto}
.docs-nav p,.docs-toc p{margin:0 0 12px;color:var(--muted);font-size:11px;font-weight:760;letter-spacing:.1em;text-transform:uppercase}
.docs-nav ul,.docs-toc ul{list-style:none;margin:0 0 24px;padding:0;display:grid;gap:3px}
.docs-nav a,.docs-toc a{display:block;padding:6px 9px;border-radius:8px;color:var(--ink-soft);line-height:1.45}
.docs-nav a:hover,.docs-toc a:hover{background:var(--surface-soft);text-decoration:none}
.docs-nav a[aria-current="page"]{background:var(--brand-soft);color:var(--brand);font-weight:680}
.docs-toc a{color:var(--muted);font-size:13px}
.docs-mobile-nav{display:none;margin-bottom:20px}
.docs-mobile-nav summary{cursor:pointer;padding:11px 14px;border:1px solid var(--line);border-radius:10px;background:var(--surface);font-weight:680}
.breadcrumbs{display:flex;gap:7px;align-items:center;margin:0 0 18px;color:var(--muted);font-size:13px;flex-wrap:wrap}
.breadcrumbs a{color:var(--muted)}
.doc-title{margin-bottom:18px}
.doc-content h2{margin-top:40px;padding-top:2px}
.doc-content h3{margin-top:28px}
.doc-content ul,.doc-content ol{padding-left:22px}
.doc-content li{margin:7px 0}
.api-meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin:18px 0 0}
.api-meta div{min-width:0}
.api-meta dt{margin:0 0 3px;color:var(--muted);font-size:11px;font-weight:760;letter-spacing:.08em;text-transform:uppercase}
.api-meta dd{margin:0;color:var(--ink-soft);font-size:14px;overflow-wrap:anywhere}
.doc-content .anchor{color:inherit}
.doc-content .anchor:hover{color:var(--brand);text-decoration:none}
.doc-nav{padding:22px 0 0;margin-top:48px;border-top:1px solid var(--line);display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:3%;max-width:680px}
.doc-nav a{display:block;padding:12px 14px;border:1px solid var(--line);border-radius:10px;min-width:0}
.doc-nav a:hover{border-color:var(--brand);text-decoration:none}
.doc-nav span{display:block;color:var(--muted);font-size:12px;margin-bottom:2px}
.dashboard-grid{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:44px;align-items:start}
.dashboard-main{min-width:0}
.dashboard-side{position:sticky;top:88px;display:grid;gap:28px;padding:24px;background:var(--surface);border-radius:18px;box-shadow:var(--shadow-soft)}
.panel{border-top:1px solid var(--line);padding-top:20px}
.dashboard-side .panel:first-child{border-top:0;padding-top:0}
.dashboard-main>.section-head:first-child{margin-top:24px}
.panel h2,.panel h3{margin:0 0 14px}
.panel h2{font-size:19px}
.install-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(220px,300px);gap:22px;align-items:center;padding:18px 0;border-bottom:1px solid var(--line)}
.install-row h3{margin:0 0 3px;font-size:16px}
.install-row p{margin:0;color:var(--muted);font-size:13px}
.install-row p strong{display:block;color:var(--ink-soft);font-size:14px}
.install-row p span{display:block;color:var(--muted);font-size:12px}
.install-row .inline{justify-self:end}
.install-form{display:flex;justify-self:end;gap:9px;align-items:center;width:100%;max-width:300px}
.install-form select{flex:1 1 170px;width:auto;min-width:0;min-height:36px;font-size:13px}
.install-form button{flex:0 0 auto;min-height:36px}
.account-block h2{margin:0 0 5px;font-size:20px}
.account-block p{margin:0}
.consent-wrap{max-width:600px;margin:20px auto 0}
.consent{text-align:center;padding:42px 36px}
.consent-mark{width:56px;height:56px;margin:0 auto 18px;color:var(--brand)}
.consent-label{margin:0;color:var(--muted);font-size:12px;font-weight:760;letter-spacing:.12em;text-transform:uppercase}
.consent h1{font-size:28px;margin:8px 0 0}
.consent .lead{font-size:16px;margin:14px auto 24px}
.consent .field{text-align:left;max-width:420px;margin:0 auto}
.consent-actions{display:flex;justify-content:center;gap:10px;flex-wrap:wrap;margin-top:26px}
.auth-wrap{max-width:460px;margin:36px auto 0}
.auth-wrap h1{font-size:32px}
.error-page{max-width:580px;margin:40px auto 0;text-align:center}
.error-code{font-size:76px;line-height:1;font-weight:800;letter-spacing:-.06em;color:var(--brand)}
.error-page .lead{margin:16px auto 26px}
footer{max-width:var(--content-max);margin:0 auto;padding:26px var(--gutter) 42px;border-top:1px solid var(--line);color:var(--muted);font-size:13px}
footer a{color:var(--muted)}
.footer-main{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
.footer-note{margin:12px 0 0;max-width:760px}
@media (max-width:1080px){
  .docs-shell{grid-template-columns:190px minmax(0,1fr)}
  .docs-toc{display:none}
  .dashboard-grid{grid-template-columns:minmax(0,1fr) 260px;gap:30px}
}
@media (max-width:820px){
  .site-nav{height:auto;min-height:60px;padding-block:10px;flex-wrap:wrap;gap:10px 14px}
  .nav-links{order:3;width:100%;margin-left:0;overflow-x:auto}
  .nav-actions{margin-left:auto}
  main{padding-top:34px}
  .hero{padding:30px 14px 42px;border-radius:22px}
  .dashboard-grid{grid-template-columns:1fr;gap:32px}
  .dashboard-side{position:static}
  .docs-shell{display:block}
  .docs-nav-desktop{display:none}
  .docs-nav-mobile{position:static;display:block;padding:8px 0 0;border-right:0}
  .docs-mobile-nav{display:block}
  .section-head{align-items:flex-start;flex-direction:column}
  .section-head p{text-align:left}
  .install-row{grid-template-columns:1fr}
  .install-row .inline,.install-form{justify-self:stretch;max-width:none}
  .install-form{flex-wrap:wrap}
  .install-form select{flex:1 1 220px}
  .api-meta{grid-template-columns:1fr}
}
@media (max-width:520px){
  .app-row{padding-block:16px}
  .form-card,.consent{padding:24px 20px}
  .hero-code{display:none}
  .doc-nav{grid-template-columns:1fr}
}
@media (prefers-reduced-motion:reduce){
  html{scroll-behavior:auto}
  *{transition:none!important}
}
`;

const BRAND_MARK = `<svg class="brand-mark" viewBox="0 0 32 32" fill="none" aria-hidden="true"><rect x="2.5" y="2.5" width="27" height="27" rx="9" stroke="currentColor" stroke-width="2"/><path d="M10 22V10l12 12V10" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const HERO_MARK = `<svg class="hero-mark" viewBox="0 0 64 64" fill="none" aria-hidden="true"><rect x="4" y="4" width="56" height="56" rx="18" fill="currentColor" fill-opacity=".12"/><rect x="4" y="4" width="56" height="56" rx="18" stroke="currentColor" stroke-width="2"/><path d="M20 44V20l24 24V20" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const GITHUB_URL = "https://github.com/Six-Yao/nova-mcp";
const EXTERNAL_ICON = `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6 3h7v7M13 3 5.5 10.5M12 9v4H3V4h4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

export function brandMark(): string {
  return BRAND_MARK;
}

export function heroMark(): string {
  return HERO_MARK;
}

function navLink(
  key: NavKey,
  href: string,
  label: string,
  activeNav: NavKey | undefined,
): string {
  const active = activeNav === key;
  return `<a href="${href}"${active ? ` class="active" aria-current="page"` : ""}>${label}</a>`;
}

export function layout(content: string, options: LayoutOptions): string {
  const active = options.activeNav;
  const user = options.user ?? null;
  const nav = [
    user ? navLink("dashboard", "/dashboard", "控制台", active) : "",
    navLink("docs", "/docs", "接入文档", active),
  ].join("");
  const account =
    user || active === "login"
      ? ""
      : `<a class="account-link" href="/login">登录</a>`;
  const actions = `<div class="nav-actions"><a class="external" href="${GITHUB_URL}" target="_blank" rel="noopener noreferrer" aria-label="在 GitHub 查看 Nova">GitHub${EXTERNAL_ICON}</a>${account}</div>`;
  const mainClass =
    options.width === "docs" ? "docs" : options.width === "dashboard" ? "dashboard" : "";
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>${escapeHtml(options.title)} · Nova</title>
  <style>${STYLE}</style>
</head>
<body${options.width === "docs" ? ` class="docs-page"` : ""}>
  <a class="skip-link" href="#main">跳到正文</a>
  <header class="site-header">
    <nav class="site-nav" aria-label="主导航">
      <a class="brand" href="/"${active === "home" ? ` aria-current="page"` : ""}>${BRAND_MARK}<span>Nova</span></a>
      <div class="nav-links">${nav}</div>
      ${actions}
    </nav>
  </header>
  <main id="main"${mainClass ? ` class="${mainClass}"` : ""}>${content}</main>
  <footer>
    <div class="footer-main">
      <span>Nova v${escapeHtml(NOVA_VERSION)}</span>
    </div>
    <p class="footer-note">Nova 只负责身份与会话代理。下游不会收到密码、CASTGC 或门户 Cookie。</p>
  </footer>
</body>
</html>`;
}
