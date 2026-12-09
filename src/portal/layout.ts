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
  --measure:1180px;
  --gutter:clamp(20px,4vw,40px);
  --read:44rem;

  --paper:#f6f2ea;
  --sheet:#fffdf9;
  --sheet-2:#f1ece2;
  --ink:#1a1d24;
  --ink-2:#3d434f;
  --ink-3:#6b7180;
  --rule:#e2dbcd;
  --rule-2:#cdc4b1;

  --accent:#b23a1e;
  --accent-ink:#8f2c15;
  --accent-wash:#fbeee8;
  --ok:#17603f;
  --ok-wash:#e7f2ea;
  --warn:#855109;
  --warn-wash:#fbf0dc;
  --danger:#a5251b;
  --danger-wash:#fbece9;

  --serif:"Noto Serif SC","Noto Serif CJK SC","Source Han Serif SC","Songti SC","STSong",ui-serif,Georgia,serif;
  --sans:"Inter","PingFang SC","Noto Sans SC","Noto Sans CJK SC","Microsoft YaHei",system-ui,-apple-system,"Segoe UI",sans-serif;
  --mono:ui-monospace,SFMono-Regular,"JetBrains Mono",Menlo,Consolas,monospace;

  --lift:0 1px 0 rgba(26,29,36,.04),0 18px 40px -24px rgba(26,29,36,.18);
  --hair:1px solid var(--rule);
  --ease:cubic-bezier(.2,.7,.2,1);
}
@media (prefers-color-scheme:dark){
  :root{
    --paper:#12141a;
    --sheet:#191c24;
    --sheet-2:#1f232d;
    --ink:#f1ede4;
    --ink-2:#c9c5bb;
    --ink-3:#939087;
    --rule:#2a2e39;
    --rule-2:#3b4150;
    --accent:#f08a6a;
    --accent-ink:#f6a98f;
    --accent-wash:#2c1c18;
    --ok:#6fc79a;
    --ok-wash:#15261e;
    --warn:#e6bd7a;
    --warn-wash:#2a2215;
    --danger:#f2908a;
    --danger-wash:#2d1a18;
    --lift:0 1px 0 rgba(0,0,0,.3),0 20px 44px -26px rgba(0,0,0,.7);
  }
}

*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth;scroll-padding-top:96px}
body{
  margin:0;
  background:var(--paper);
  color:var(--ink);
  font:400 16px/1.75 var(--sans);
  -webkit-font-smoothing:antialiased;
  text-rendering:optimizeLegibility;
}
::selection{background:var(--accent-wash);color:var(--accent-ink)}

h1,h2,h3,h4{margin:0;color:var(--ink);font-family:var(--serif);font-weight:600;line-height:1.25;letter-spacing:-.005em}
h1{font-size:clamp(32px,4.4vw,46px);line-height:1.15;letter-spacing:-.02em}
h2{font-size:clamp(21px,2.2vw,25px)}
h3{font-size:18px}
h4{font-size:16px}
p{margin:14px 0}
a{color:var(--accent-ink);text-decoration:underline;text-decoration-color:color-mix(in srgb,var(--accent) 38%,transparent);text-underline-offset:3px;text-decoration-thickness:1px;transition:color .16s var(--ease),text-decoration-color .16s var(--ease)}
a:hover{color:var(--accent);text-decoration-color:currentColor}
strong{font-weight:650}
hr{border:0;border-top:var(--hair);margin:40px 0}
code{font-family:var(--mono);font-size:.88em}
:where(h1,h2,h3,h4,p,li,td,dd,dt) code{background:var(--sheet-2);border-radius:5px;padding:.12em .4em}
td code{background:var(--sheet)}

button,a,select,input,summary{-webkit-appearance:none;appearance:none;font:inherit}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px;border-radius:6px}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.skip-link{position:fixed;left:16px;top:-80px;z-index:50;padding:10px 16px;border-radius:999px;background:var(--ink);color:var(--paper);font-size:14px;text-decoration:none}
.skip-link:focus{top:14px}

.lead{margin:16px 0 0;max-width:var(--read);color:var(--ink-2);font-size:18px;line-height:1.8}
.muted{color:var(--ink-3)}
.small{font-size:13px;line-height:1.65}
.eyebrow{margin:0 0 12px;color:var(--accent-ink);font-size:12px;font-weight:700;letter-spacing:.16em;text-transform:uppercase}
.row{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.spread{display:flex;align-items:flex-start;justify-content:space-between;gap:18px;flex-wrap:wrap}
.stack{display:grid;gap:18px}
.empty-hint{margin:18px 0;color:var(--ink-3)}

/* ---------- header ---------- */
.site-header{position:sticky;top:0;z-index:20;background:color-mix(in srgb,var(--paper) 86%,transparent);backdrop-filter:saturate(140%) blur(12px);border-bottom:var(--hair)}
.site-nav{max-width:var(--measure);margin:0 auto;padding:0 var(--gutter);height:64px;display:flex;align-items:center;gap:8px}
.brand{display:inline-flex;align-items:center;gap:10px;margin-right:18px;color:var(--ink);font-family:var(--serif);font-size:19px;font-weight:700;letter-spacing:.01em;text-decoration:none}
.brand:hover{color:var(--accent);text-decoration:none}
.brand-mark{width:26px;height:26px;color:var(--accent)}
.nav-links{display:flex;align-items:center;gap:2px}
.nav-links a{position:relative;padding:8px 12px;border-radius:8px;color:var(--ink-2);font-size:14px;font-weight:600;text-decoration:none}
.nav-links a:hover{color:var(--ink);background:var(--sheet-2)}
.nav-links a.active{color:var(--accent-ink)}
.nav-links a.active::after{content:"";position:absolute;left:12px;right:12px;bottom:2px;height:2px;border-radius:2px;background:var(--accent)}
.nav-actions{display:flex;align-items:center;gap:14px;margin-left:auto}
.nav-actions .external{display:inline-flex;align-items:center;gap:6px;color:var(--ink-3);font-size:13px;font-weight:600;line-height:1;text-decoration:none}
.nav-actions .external:hover{color:var(--accent)}
.nav-actions .external-icon{display:block;flex:0 0 auto;width:11px;height:11px;margin-top:-1px}
.account-link{display:inline-flex;align-items:center;min-height:34px;padding:0 16px;border:var(--hair);border-radius:999px;background:var(--sheet);color:var(--ink);font-size:14px;font-weight:650;text-decoration:none}
.account-link:hover{border-color:var(--accent);color:var(--accent-ink);text-decoration:none}

main{max-width:var(--measure);margin:0 auto;padding:56px var(--gutter) 96px}
main.dashboard,main.docs{max-width:var(--measure)}

/* ---------- buttons ---------- */
.button,button{
  display:inline-flex;align-items:center;justify-content:center;gap:8px;
  min-height:40px;padding:0 18px;border:1px solid transparent;border-radius:999px;
  background:var(--accent);color:#fff;font-size:14px;font-weight:650;line-height:1;
  text-decoration:none;white-space:nowrap;cursor:pointer;
  transition:background .16s var(--ease),color .16s var(--ease),border-color .16s var(--ease),transform .16s var(--ease);
}
.button:hover,button:hover{background:var(--accent-ink);color:#fff;text-decoration:none}
.button:active,button:active{transform:translateY(1px)}
.button.secondary,button.secondary{background:transparent;color:var(--ink);border-color:var(--rule-2)}
.button.secondary:hover,button.secondary:hover{background:var(--sheet);border-color:var(--ink-3)}
button.danger,button.text-danger{background:transparent;color:var(--danger);border-color:transparent;padding-inline:10px}
button.danger:hover,button.text-danger:hover{background:var(--danger-wash);color:var(--danger)}
button.quiet{background:transparent;color:var(--ink-2);border-color:var(--rule-2);padding-inline:14px}
button.quiet:hover{background:var(--sheet);color:var(--ink)}
.text-link{font-weight:650;text-decoration:none}
.text-link::after{content:" →";font-weight:500}
.text-link:hover{text-decoration:underline}

/* ---------- home ---------- */
.hero{padding:8px 0 56px}
.hero-grid{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,.95fr);gap:clamp(28px,5vw,64px);align-items:center}
.hero h1{max-width:15em}
.hero .lead{max-width:34rem}
.hero-actions{display:flex;gap:12px;flex-wrap:wrap;margin-top:30px}
.hero-mark{width:54px;height:54px;margin-bottom:22px;color:var(--accent)}
.term{background:var(--sheet);border:var(--hair);border-radius:14px;box-shadow:var(--lift);overflow:hidden}
.term-bar{display:flex;align-items:center;gap:7px;padding:11px 14px;border-bottom:var(--hair);background:var(--sheet-2)}
.term-bar i{width:9px;height:9px;border-radius:50%;background:var(--rule-2)}
.term-bar span{margin-left:6px;color:var(--ink-3);font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase}
.term pre{margin:0;padding:20px 22px;background:transparent;border:0;border-radius:0;font-size:13.5px;line-height:1.7;color:var(--ink-2)}
.term pre code{white-space:pre;overflow-wrap:normal}
.term pre .k{color:var(--accent-ink)}
.term pre .s{color:var(--ok)}

.section-head{display:flex;align-items:baseline;justify-content:space-between;gap:24px;flex-wrap:wrap;margin:64px 0 6px;padding-bottom:14px;border-bottom:var(--hair)}
.section-head h2{margin:0}
.section-head p{margin:0;max-width:30rem;color:var(--ink-3);font-size:14px}
.app-list{display:grid}
.link-row{
  --row-pad:18px;
  display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:24px;
  padding:var(--row-pad) 0;border-bottom:var(--hair);
  color:inherit;text-decoration:none;
  transition:color .16s var(--ease);
}
.link-row:hover{color:inherit;text-decoration:none}
.link-row-text{display:grid;gap:2px;min-width:0}
.link-row-title{font-family:var(--serif);font-size:17px;font-weight:600;line-height:1.45;color:var(--ink);transition:color .16s var(--ease)}
.link-row-desc{color:var(--ink-3);font-size:14px;line-height:1.65}
.link-row:hover .link-row-title{color:var(--accent-ink)}
.link-row .arrow{width:20px;height:20px;color:var(--ink-3);transition:transform .16s var(--ease),color .16s var(--ease)}
.link-row:hover .arrow{color:var(--accent);transform:translateX(4px)}
.dev-note{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:clamp(20px,4vw,48px);padding-top:22px}
.dev-note p{margin:0 0 12px;color:var(--ink-2)}

/* ---------- generic surfaces ---------- */
.card,.form-card{background:var(--sheet);border:var(--hair);border-radius:16px;padding:26px}
.form-card{box-shadow:var(--lift)}
.notice{margin:22px 0;padding:14px 18px;border-radius:12px;border-left:3px solid var(--accent);background:var(--accent-wash);color:var(--ink-2);font-size:14.5px}
.notice strong{display:block;margin-bottom:2px;color:var(--ink)}
.notice.ok{border-left-color:var(--ok);background:var(--ok-wash)}
.notice.warn{border-left-color:var(--warn);background:var(--warn-wash)}
.notice.error{border-left-color:var(--danger);background:var(--danger-wash)}
.tag{display:inline-flex;align-items:center;gap:7px;padding:3px 10px;border-radius:999px;background:var(--sheet-2);color:var(--ink-3);font-size:12px;font-weight:650;white-space:nowrap}
.tag::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.tag.ok{background:var(--ok-wash);color:var(--ok)}
.tag.bad{background:var(--danger-wash);color:var(--danger)}

table{width:100%;border-collapse:collapse;margin:20px 0;font-size:14px}
th,td{padding:12px 12px 12px 0;text-align:left;vertical-align:top;border-bottom:var(--hair)}
th{color:var(--ink-3);font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;white-space:nowrap}
tbody tr:last-child td{border-bottom:0}
td:last-child,th:last-child{padding-right:0}

pre{margin:20px 0;padding:18px 20px;overflow:auto;border-radius:12px;background:var(--sheet-2);color:var(--ink-2);font-size:13px;line-height:1.7}
pre code{font-size:inherit;background:none;padding:0}
.code-card{margin:20px 0;border:var(--hair);border-radius:12px;background:var(--sheet);overflow:hidden}
.code-card .code-label{padding:10px 16px;border-bottom:var(--hair);background:var(--sheet-2);color:var(--ink-3);font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase}
.code-card pre{margin:0;border-radius:0;background:transparent}

/* ---------- forms ---------- */
form.inline{display:inline}
label{display:block;margin:16px 0 6px;color:var(--ink-2);font-size:13px;font-weight:650;letter-spacing:.01em}
input,select{width:100%;min-height:42px;padding:9px 13px;border:var(--hair);border-color:var(--rule-2);border-radius:10px;background:var(--sheet);color:var(--ink);font-size:15px;transition:border-color .16s var(--ease),box-shadow .16s var(--ease)}
input:hover,select:hover{border-color:var(--ink-3)}
input:focus,select:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-wash);outline:none}
input[type=password]{letter-spacing:.08em}
select{cursor:pointer;padding-right:34px;background-image:linear-gradient(45deg,transparent 50%,var(--ink-3) 50%),linear-gradient(135deg,var(--ink-3) 50%,transparent 50%);background-position:calc(100% - 18px) 19px,calc(100% - 13px) 19px;background-size:5px 5px,5px 5px;background-repeat:no-repeat}
.field-note{margin:7px 0 0;color:var(--ink-3);font-size:12px}
.form-actions{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin-top:24px}
.form-actions a{font-size:14px}

/* ---------- dashboard ---------- */
.dashboard-grid{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:clamp(28px,4.4vw,60px);align-items:start;margin-top:40px}
.dashboard-main{min-width:0}
.dashboard-main>.section-head:first-child{margin-top:18px}
.dashboard-side{position:sticky;top:96px;display:grid;gap:26px;padding:18px 26px 26px;background:var(--sheet);border:var(--hair);border-radius:16px}
.panel h2,.panel h3{margin:0 0 14px}
.panel h2{font-size:clamp(21px,2.2vw,25px)}
.panel h3{font-size:15px;font-family:var(--sans);font-weight:700;letter-spacing:.04em;color:var(--ink-3);text-transform:uppercase}
.dashboard-side .panel+.panel{padding-top:22px;border-top:var(--hair)}
.account-block p{margin:0;font-size:14px}
.account-block form{margin-top:16px}
.install-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(220px,300px);gap:22px;align-items:center;padding:20px 0;border-bottom:var(--hair)}
.install-row h3{margin:0 0 4px;font-size:17px}
.install-row h3 a{color:inherit;text-decoration:none}
.install-row h3 a:hover{color:var(--accent-ink)}
.install-row p{margin:0;color:var(--ink-3);font-size:13px}
.install-row p strong{display:block;color:var(--ink-2);font-size:14px;font-weight:600}
.install-row p span{display:block;margin-top:2px;color:var(--ink-3);font-size:12px}
.install-form{display:flex;justify-self:end;align-items:center;gap:8px;width:100%;max-width:300px}
.install-form.high-risk{display:grid;gap:10px;max-width:420px}
.install-form-row{display:flex;align-items:center;gap:8px}
.install-form select{flex:1 1 170px;width:auto;min-width:0;min-height:38px;font-size:13px;padding-block:6px}
.install-form button{flex:0 0 auto;min-height:38px;padding-inline:14px}
.identity{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:13px 0;border-bottom:var(--hair)}
.identity:last-child{border-bottom:0;padding-bottom:0}
.identity strong{display:block;font-size:14.5px;font-weight:600}
.identity span{display:block;margin-top:1px;color:var(--ink-3);font-size:12.5px}

/* ---------- docs ---------- */
.docs-mobile-nav{display:none;margin-bottom:22px}
.docs-mobile-nav summary{cursor:pointer;padding:11px 14px;border:var(--hair);border-radius:10px;background:var(--sheet);font-size:14px;font-weight:650}
.docs-shell{display:grid;grid-template-columns:210px minmax(0,1fr) 168px;gap:clamp(24px,3.4vw,44px);align-items:start}
.docs-nav,.docs-toc{position:sticky;top:96px;font-size:14px}
.docs-nav-desktop{max-height:calc(100vh - 120px);overflow-y:auto;padding-right:14px;border-right:var(--hair)}
.docs-nav p,.docs-toc p{margin:0 0 10px;color:var(--ink-3);font-size:11px;font-weight:700;letter-spacing:.14em;text-transform:uppercase}
.docs-nav ul,.docs-toc ul{list-style:none;margin:0 0 26px;padding:0;display:grid;gap:2px}
.docs-nav a,.docs-toc a{display:block;padding:6px 10px;border-radius:8px;color:var(--ink-2);line-height:1.5;text-decoration:none}
.docs-nav a:hover,.docs-toc a:hover{background:var(--sheet-2);color:var(--ink)}
.docs-nav a[aria-current=page]{background:var(--accent-wash);color:var(--accent-ink);font-weight:650}
.docs-toc{border-left:var(--hair);padding-left:14px}
.docs-toc a{color:var(--ink-3);font-size:13px}
.docs-toc a:hover{color:var(--accent-ink);background:transparent}
.breadcrumbs{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 16px;color:var(--ink-3);font-size:13px}
.breadcrumbs a{color:var(--ink-3);text-decoration:none}
.breadcrumbs a:hover{color:var(--accent-ink)}
.doc-title{padding-bottom:22px;border-bottom:var(--hair)}
.doc-content{min-width:0;max-width:var(--read)}
.doc-content h2{margin:48px 0 0;padding-top:2px;scroll-margin-top:96px}
.doc-content h2:first-of-type{margin-top:36px}
.doc-content h3{margin:30px 0 0}
.doc-content ul,.doc-content ol{padding-left:22px}
.doc-content li{margin:8px 0}
.doc-index{list-style:none;margin:18px 0 0;padding:0;border-top:var(--hair)}
.doc-index li{border-bottom:var(--hair)}
.api-meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px 24px;margin:22px 0 0;padding:20px;border:var(--hair);border-radius:12px;background:var(--sheet)}
.api-meta div{min-width:0}
.api-meta dt{margin:0 0 4px;color:var(--ink-3);font-size:11px;font-weight:700;letter-spacing:.12em;text-transform:uppercase}
.api-meta dd{margin:0;color:var(--ink-2);font-size:14px;overflow-wrap:anywhere}
.doc-nav{margin-top:56px;padding-top:26px;border-top:var(--hair);display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:3%;max-width:44rem}
.doc-nav a{display:block;padding:14px 16px;border:var(--hair);border-radius:12px;background:var(--sheet);min-width:0;color:var(--ink);text-decoration:none;transition:border-color .16s var(--ease)}
.doc-nav a:hover{border-color:var(--accent);color:var(--accent-ink);text-decoration:none}
.doc-nav span{display:block;margin-bottom:3px;color:var(--ink-3);font-size:12px}

/* ---------- auth ---------- */
.auth-wrap{max-width:440px;margin:20px auto 0}
.auth-wrap h1{font-size:clamp(28px,3.4vw,34px)}
.auth-wrap .lead{font-size:16px}
.auth-wrap .form-card{margin-top:26px}
.consent-wrap{max-width:560px;margin:16px auto 0}
.consent{text-align:center;padding:38px 34px}
.consent-mark{width:50px;height:50px;margin:0 auto 16px;color:var(--accent)}
.consent-mark .hero-mark{display:block;width:50px;height:50px;margin:0}
.consent-label{margin:0;color:var(--ink-3);font-size:11px;font-weight:700;letter-spacing:.16em;text-transform:uppercase}
.consent h1{margin:8px 0 0;font-size:clamp(24px,3vw,30px)}
.consent .lead{margin:12px auto 22px;font-size:16px}
.consent .field{text-align:left;max-width:400px;margin:0 auto}
.consent .small{margin:18px auto 0;max-width:400px}
.consent-actions{display:flex;justify-content:center;gap:10px;flex-wrap:wrap;margin-top:26px}
.risk-card{margin:20px 0 0;padding:16px 18px;border:1px solid color-mix(in srgb,var(--danger) 38%,var(--rule));border-radius:12px;background:var(--danger-wash);text-align:left;font-size:13.5px;line-height:1.7;color:var(--ink-2)}
.risk-card>strong{display:block;margin-bottom:4px;color:var(--danger);font-size:14px}
.risk-card p{margin:8px 0}
.risk-card .risk-meta{font-size:12.5px;color:var(--ink-3)}
.risk-card code{overflow-wrap:anywhere}
.risk-card.risk-disabled{border-color:var(--rule);background:var(--sheet-2)}
.risk-card.risk-disabled>strong{color:var(--ink-2)}
.checkbox-row{display:flex;align-items:flex-start;gap:10px;margin:14px 0 0;padding-top:12px;border-top:1px solid color-mix(in srgb,var(--danger) 18%,transparent);color:var(--ink);font-size:13px;font-weight:600;line-height:1.55;cursor:pointer}
.checkbox-row input{flex:0 0 auto;width:18px;height:18px;min-height:0;margin:2px 0 0;padding:0;accent-color:var(--accent)}
.consent .risk-card{max-width:430px;margin-inline:auto}
.error-page{max-width:520px;margin:48px auto 0;text-align:center}
.error-code{font-family:var(--serif);font-size:clamp(72px,12vw,112px);line-height:1;font-weight:700;letter-spacing:-.04em;color:var(--accent)}
.error-page h1{margin-top:12px;font-size:clamp(26px,3.2vw,32px)}
.error-page .lead{margin:14px auto 26px}

/* ---------- footer ---------- */
footer{max-width:var(--measure);margin:0 auto;padding:26px var(--gutter) 48px;border-top:var(--hair);color:var(--ink-3);font-size:13px}
.footer-main{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
.footer-note{margin:10px 0 0;max-width:44rem}

/* ---------- responsive ---------- */
@media (max-width:1080px){
  .docs-shell{grid-template-columns:196px minmax(0,1fr)}
  .docs-toc{display:none}
  .dashboard-grid{grid-template-columns:minmax(0,1fr) 280px;gap:28px}
  .hero-grid{gap:32px}
}
@media (max-width:860px){
  .site-nav{height:auto;min-height:64px;padding-block:10px;flex-wrap:wrap;gap:8px 12px}
  .nav-links{order:3;width:100%;overflow-x:auto}
  .nav-actions{margin-left:auto}
  main{padding-top:36px}
  .hero{padding-bottom:40px}
  .hero-grid,.dev-note{grid-template-columns:1fr}
  .dev-note{grid-template-columns:1fr;gap:14px}
  .dashboard-grid{grid-template-columns:1fr;gap:32px}
  .dashboard-side{position:static}
  .docs-shell{display:block}
  .docs-nav-desktop{display:none}
  .docs-nav-mobile{position:static;padding:10px 0 0;border-right:0}
  .docs-mobile-nav{display:block}
  .section-head{margin-top:48px}
  .install-row{grid-template-columns:1fr;gap:14px}
  .install-form,.install-row .inline{justify-self:stretch;max-width:none}
  .install-form{flex-wrap:wrap}
  .install-form.high-risk{max-width:none}
  .install-form-row{flex-wrap:wrap}
  .install-form select{flex:1 1 220px}
  .api-meta{grid-template-columns:1fr}
}
@media (max-width:520px){
  .term pre{padding:16px 16px;font-size:12.5px}
  .term pre code{white-space:pre-wrap;overflow-wrap:anywhere}
  .form-card,.consent{padding:26px 20px}
  .doc-nav{grid-template-columns:1fr}
  .hero-actions .button{flex:1 1 auto}
}
@media (prefers-reduced-motion:reduce){
  html{scroll-behavior:auto}
  *{transition:none!important}
}
`;

const BRAND_MARK = `<svg class="brand-mark" viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M16 2.5 29.5 16 16 29.5 2.5 16Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M11 21V11l10 10V11" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const HERO_MARK = `<svg class="hero-mark" viewBox="0 0 64 64" fill="none" aria-hidden="true"><path d="M32 5 59 32 32 59 5 32Z" fill="currentColor" fill-opacity=".1"/><path d="M32 5 59 32 32 59 5 32Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M22 42V22l20 20V22" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const GITHUB_URL = "https://github.com/Six-Yao/nova-mcp";
const EXTERNAL_ICON = `<svg class="external-icon" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M4.2 2.2h5.6v5.6M9.8 2.2 3.4 8.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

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
