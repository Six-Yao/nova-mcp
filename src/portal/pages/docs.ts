import {
  escapeHtml,
  type DataResourceDescriptor,
} from "../../core/api.js";
import {
  codeBlock,
  dataTable,
  linkRow,
  notice,
} from "../components.js";
import { layout, type PageUser } from "../layout.js";

export interface DocsPageInput {
  baseUrl: string;
  resources: readonly DataResourceDescriptor[];
  user?: PageUser | null;
}

interface DocsNavItem {
  id: string;
  path: string;
  title: string;
  description: string;
}

interface DocsNavGroup {
  title: string;
  items: DocsNavItem[];
}

interface DocsPageMeta extends DocsNavItem {
  toc: Array<{ id: string; title: string }>;
}

const GUIDE_PAGES: DocsNavItem[] = [
  {
    id: "overview",
    path: "/docs",
    title: "文档概览",
    description: "接入路线、页面分工和阅读顺序。",
  },
  {
    id: "quick-start",
    path: "/docs/quick-start",
    title: "快速开始",
    description: "连接客户端、完成授权并安装第一个应用。",
  },
];

const CONTRACT_PAGES: DocsNavItem[] = [
  {
    id: "identity",
    path: "/docs/identity",
    title: "身份与授权",
    description: "principal、scope 和身份断言。",
  },
  {
    id: "data",
    path: "/docs/data",
    title: "数据面",
    description: "数据端点、资源发现和错误语义。",
  },
  {
    id: "registration",
    path: "/docs/registration",
    title: "注册受管 MCP",
    description: "注册参数和上游服务要求。",
  },
];

const API_OVERVIEW: DocsNavItem = {
  id: "api",
  path: "/docs/api",
  title: "API 概览",
  description: "按资源查找接口、参数、schema 和响应信封。",
};

const SPECIAL_API_PAGES: DocsNavItem[] = [
  {
    id: "file-delivery",
    path: "/docs/file-delivery",
    title: "文件交付",
    description: "Box 专用资料库、文件凭证和直传流程。",
  },
  {
    id: "browser-access",
    path: "/docs/browser-access",
    title: "浏览器访问",
    description: "浏览器提供者、自动登录握手和 CAS 交接。",
  },
];

function apiAnchor(resource: DataResourceDescriptor): string {
  return `api-${resource.namespace}-${resource.resource}`;
}

function apiResourcePath(resource: DataResourceDescriptor): string {
  return `/docs/api/${encodeURIComponent(resource.namespace)}/${encodeURIComponent(resource.resource)}`;
}

function apiResourcePage(resource: DataResourceDescriptor): DocsNavItem {
  return {
    id: apiAnchor(resource),
    path: apiResourcePath(resource),
    title: `${resource.namespace}/${resource.resource}`,
    description: resource.description,
  };
}

function apiResourceMeta(resource: DataResourceDescriptor): DocsPageMeta {
  return {
    ...apiResourcePage(resource),
    toc: [
      { id: "request", title: "请求" },
      { id: "schema", title: "数据结构" },
      { id: "envelope", title: "响应信封" },
    ],
  };
}

function navGroups(
  resources: readonly DataResourceDescriptor[],
): DocsNavGroup[] {
  return [
    { title: "开始使用", items: GUIDE_PAGES },
    { title: "接入契约", items: CONTRACT_PAGES },
    {
      title: "API",
      items: [
        API_OVERVIEW,
        ...SPECIAL_API_PAGES,
        ...resources.map(apiResourcePage),
      ],
    },
  ];
}

function orderedPages(
  resources: readonly DataResourceDescriptor[],
): DocsNavItem[] {
  return [
    ...GUIDE_PAGES,
    ...CONTRACT_PAGES,
    API_OVERVIEW,
    ...SPECIAL_API_PAGES,
    ...resources.map(apiResourcePage),
  ];
}

function underApi(pageId: string): boolean {
  return (
    pageId.startsWith("api-") ||
    SPECIAL_API_PAGES.some((item) => item.id === pageId)
  );
}

const META: Record<string, DocsPageMeta> = {
  overview: {
    ...GUIDE_PAGES[0]!,
    toc: [
      { id: "routes", title: "选择接入路线" },
      { id: "reading", title: "阅读顺序" },
      { id: "boundaries", title: "边界" },
    ],
  },
  "quick-start": {
    ...GUIDE_PAGES[1]!,
    toc: [
      { id: "connect", title: "连接客户端" },
      { id: "authorize", title: "完成 OAuth 授权" },
      { id: "install", title: "安装应用" },
      { id: "check", title: "确认连接" },
    ],
  },
  identity: {
    ...CONTRACT_PAGES[0]!,
    toc: [
      { id: "principals", title: "身份入口" },
      { id: "scope", title: "授权范围" },
      { id: "assertion", title: "身份断言" },
      { id: "data-token", title: "数据凭证" },
    ],
  },
  "file-delivery": {
    ...SPECIAL_API_PAGES[0]!,
    toc: [
      { id: "flow", title: "交付流程" },
      { id: "base", title: "调用约定" },
      { id: "token", title: "文件凭证" },
      { id: "create", title: "创建交付" },
      { id: "upload", title: "上传文件" },
      { id: "download", title: "获取下载" },
      { id: "handoff", title: "交给本地 Agent" },
      { id: "cleanup", title: "结束交付" },
      { id: "errors", title: "错误语义" },
    ],
  },
  "browser-access": {
    ...SPECIAL_API_PAGES[1]!,
    toc: [
      { id: "flow", title: "能力与职责" },
      { id: "authorize", title: "注册与授权" },
      { id: "marker", title: "登录标记" },
      { id: "handoff", title: "自动握手" },
      { id: "results", title: "返回结果" },
      { id: "deployment", title: "部署边界" },
      { id: "security", title: "安全与错误" },
    ],
  },
  data: {
    ...CONTRACT_PAGES[1]!,
    toc: [
      { id: "endpoints", title: "端点" },
      { id: "discovery", title: "资源发现" },
      { id: "errors", title: "错误语义" },
    ],
  },
  api: {
    ...API_OVERVIEW,
    toc: [
      { id: "overview", title: "概览" },
      { id: "special", title: "特殊接口" },
      { id: "resources", title: "数据资源" },
      { id: "envelope", title: "响应信封" },
    ],
  },
  registration: {
    ...CONTRACT_PAGES[2]!,
    toc: [
      { id: "parameters", title: "注册参数" },
      { id: "upstream", title: "上游要求" },
      { id: "verification", title: "连接检查" },
    ],
  },
};

function docNav(
  activeId: string,
  mobile: boolean,
  resources: readonly DataResourceDescriptor[],
): string {
  const groups = navGroups(resources).map(
    (group) => `<p>${escapeHtml(group.title)}</p><ul>${group.items
      .map(
        (item) =>
          `<li><a href="${item.path}"${item.id === activeId ? ` aria-current="page"` : ""}>${escapeHtml(item.title)}</a></li>`,
      )
      .join("")}</ul>`,
  ).join("");
  if (mobile) {
    return `<details class="docs-mobile-nav"><summary>文档目录</summary><nav class="docs-nav docs-nav-mobile" aria-label="文档目录">${groups}</nav></details>`;
  }
  return `<nav class="docs-nav docs-nav-desktop" aria-label="文档目录">${groups}</nav>`;
}

function renderDocsPage(
  pageId: string,
  content: string,
  input: DocsPageInput,
  pageOverride?: DocsPageMeta,
): string {
  const page = pageOverride ?? META[pageId];
  if (!page) throw new Error(`unknown docs page: ${pageId}`);
  const pages = orderedPages(input.resources);
  const index = pages.findIndex((item) => item.id === pageId);
  const previous = index > 0 ? pages[index - 1] : null;
  const next =
    index >= 0 && index < pages.length - 1
      ? pages[index + 1]
      : null;
  const apiTrail = underApi(pageId)
    ? `<span aria-hidden="true">/</span><a href="/docs/api">API</a>`
    : "";
  const breadcrumbs = `<nav class="breadcrumbs" aria-label="面包屑"><a href="/">Nova</a><span aria-hidden="true">/</span><a href="/docs">接入文档</a>${
    pageId === "overview"
      ? ""
      : `${apiTrail}<span aria-hidden="true">/</span><span aria-current="page">${escapeHtml(page.title)}</span>`
  }</nav>`;
  const toc = `<aside class="docs-toc" aria-label="本页目录"><p>本页</p><ul>${page.toc
    .map(
      (item) =>
        `<li><a href="#${item.id}">${escapeHtml(item.title)}</a></li>`,
    )
    .join("")}</ul></aside>`;
  const neighbours = `<div class="doc-nav">${
    previous
      ? `<a href="${previous.path}"><span>上一页</span>${escapeHtml(previous.title)}</a>`
      : "<span></span>"
  }${
    next
      ? `<a href="${next.path}" style="text-align:right"><span>下一页</span>${escapeHtml(next.title)}</a>`
      : ""
  }</div>`;
  return layout(
    `${docNav(pageId, true, input.resources)}<div class="docs-shell">${docNav(pageId, false, input.resources)}<article class="doc-content">${breadcrumbs}<header class="doc-title"><h1>${escapeHtml(page.title)}</h1><p class="lead">${escapeHtml(page.description)}</p></header>${content}${neighbours}</article>${toc}</div>`,
    { title: page.title, user: input.user, activeNav: "docs", width: "docs" },
  );
}

function docsSection(id: string, title: string, body: string): string {
  return `<h2 id="${id}">${escapeHtml(title)}</h2>${body}`;
}

export function renderDocsOverview(input: DocsPageInput): string {
  const routePages = [
    ...GUIDE_PAGES.slice(1),
    ...CONTRACT_PAGES,
  ];
  const routes = `<ul class="doc-index">${routePages
    .map(
      (item) =>
        `<li>${linkRow(item.path, item.title, item.description)}</li>`,
    )
    .join("")}</ul>`;
  return renderDocsPage(
    "overview",
    `${docsSection(
      "routes",
      "选择接入路线",
      `<p>如果你要连接现成的 MCP 客户端，从快速开始读起；如果你要开发或注册上游 MCP，先读身份与注册契约。</p>${routes}`,
    )}
${docsSection(
  "reading",
  "阅读顺序",
  `<p>推荐顺序是快速开始 → 身份与授权 → 数据面 → 注册受管 MCP。接入具体接口时再翻 API 分区。每一页只解释当前步骤需要知道的边界，完整协议以仓库中的契约文档为准。</p>`,
)}
${docsSection(
  "boundaries",
  "边界",
  `<p>Nova 负责身份和会话，不把密码、CASTGC、门户 Cookie 或长期 token 交给下游。应用只接收短期身份断言和协议头，数据在工具执行时按需拉取。</p>`,
)}`,
    input,
  );
}

export function renderDocsQuickStart(input: DocsPageInput): string {
  const base = input.baseUrl.replace(/\/$/, "");
  const config = JSON.stringify(
    {
      mcpServers: {
        example: { url: `${base}/mcp/example` },
      },
    },
    null,
    2,
  );
  return renderDocsPage(
    "quick-start",
    `${docsSection(
      "connect",
      "连接客户端",
      `<p>在支持 Streamable HTTP 的 MCP 客户端中配置受管 MCP 地址。每个应用使用自己的 slug，连接前确认该应用已经发布。</p>${codeBlock(config, "客户端配置")}`,
    )}
${docsSection(
  "authorize",
  "完成 OAuth 授权",
  `<p>客户端会打开 Nova 授权页。登录南京大学统一身份认证后，确认请求方名称并填写设备备注。</p>`,
    )}
${docsSection(
  "install",
  "安装应用",
  `<p>授权完成后进入控制台。在“可安装 MCP”里选择要连接的身份，再点击安装。Agent 和 OAuth 客户端各自建立独立连接，权限检查始终在服务端完成。</p><p><a class="text-link" href="/dashboard">前往控制台</a></p>`,
    )}
${docsSection(
  "check",
  "确认连接",
  `<p>客户端发起 MCP 请求时，Nova 会重新检查安装状态、scope 和南京大学会话。连接失效时，重新登录并确认对应身份仍然存在；卸载会立即撤销代理会话。</p>`,
    )}`,
    input,
  );
}

export function renderDocsIdentity(input: DocsPageInput): string {
  return renderDocsPage(
    "identity",
    `${docsSection(
      "principals",
      "身份入口",
      `<p>Nova 有两条独立身份入口：OAuth 客户端使用 bearer token，Agent 使用 <code>Mcp-Session-Id</code>。门户 Cookie 只用于浏览器门户和授权页，不是 MCP 凭证。</p>${dataTable(
        ["入口", "凭据", "用途"],
        [
          ["OAuth 客户端", "<code>Authorization: Bearer</code>", "连接受管 MCP"],
          ["Agent", "<code>Mcp-Session-Id</code>", "使用 Agent 会话连接"],
          ["浏览器", "门户 Cookie", "控制台和授权页"],
        ],
      )}`,
    )}
${docsSection(
  "scope",
  "授权范围",
  `<p>scope 按能力划分。数据域 scope 例如 <code>nju-academic:read</code> 覆盖该域内已发布的数据资源；文件交付使用独立能力，授权后可写入用户 Box 专用资料库并生成单文件下载链接，见<a class="text-link" href="/docs/file-delivery">文件交付</a>。</p><p>受管 MCP 注册时声明的 <code>allowed_scopes</code> 是能力上限；Agent 安装整体授予上限，OAuth 安装授予客户端已授权范围与上限的交集。用户在授权页整体确认范围，不逐项选择 resource。上游仍应按工具实际需要调用相应控制面。</p>`,
    )}
${docsSection(
  "assertion",
  "身份断言",
  `<p>代理请求时，Nova 向上游签发短期 Ed25519 断言。上游必须校验算法、签名公钥、issuer、audience 和 scope，不能只信任客户端提供的身份信息。</p>${dataTable(
    ["检查项", "要求"],
    [
      ["算法", "只接受 <code>EdDSA</code>"],
      ["公钥", "<code>/.well-known/nova-jwks.json</code>"],
      ["aud", "本 MCP 注册的 audience"],
      ["iss", "Nova 的公开 issuer"],
      ["scope", "执行操作前确认授权"],
    ],
  )}`,
    )}
${docsSection(
  "data-token",
  "数据凭证",
  `<p>Nova 把短期 data token 放在 <code>X-Nova-Data-Token</code> 请求头转发给上游。调用数据面时，上游把它放进 <code>Authorization: Bearer</code>。data token 只用于数据面，不能访问 <code>/mcp</code>。安装包含文件交付能力时，Nova 还会同请求签发独立的 <code>X-Nova-File-Token</code>。</p>`,
    )}`,
    input,
  );
}

export function renderDocsData(input: DocsPageInput): string {
  return renderDocsPage(
    "data",
    `${docsSection(
      "endpoints",
      "端点",
      `${codeBlock(
        `GET /nju/v1/resources
GET /nju/v1/resources/:namespace/:resource
Authorization: Bearer <data token>`,
        "HTTP",
      )}<p>发现端点按 token 的 scope 过滤；资源端点只接受已注册的 namespace、resource 和声明过的参数。数据面不接受任意 URL、host 或自定义 header。</p>`,
    )}
${docsSection(
  "discovery",
  "资源发现",
  `<p><code>GET /nju/v1/resources</code> 只返回 token scope 覆盖的已发布资源。资源的请求参数、schema 和响应结构见<a class="text-link" href="/docs/api">API 概览</a>。</p>`,
    )}
${docsSection(
  "errors",
  "错误语义",
  `${dataTable(
    ["HTTP", "code", "含义"],
    [
      ["400", "<code>INVALID_PARAMS</code>", "参数缺失、格式错误或未声明"],
      ["401", "<code>AUTH_REQUIRED</code>", "data token 缺失、无效或过期"],
      ["403", "<code>ACCESS_DENIED</code>", "会话失效、安装撤销或属性不满足"],
      ["403", "<code>SCOPE_REQUIRED</code>", "scope 不覆盖该 resource"],
      ["404", "<code>RESOURCE_NOT_FOUND</code>", "resource 未注册或未发布"],
      ["424", "<code>UPSTREAM_UNAVAILABLE</code>", "上游系统不可用或不可解析"],
    ],
  )}<p>错误响应包含稳定 code、可读 message 和 requestId。排障使用 requestId，不把上游响应或内部异常直接展示给用户。</p>`,
    )}`,
    input,
  );
}

export function renderDocsBrowserAccess(input: DocsPageInput): string {
  return renderDocsPage(
    "browser-access",
    `${docsSection(
      "flow",
      "能力与职责",
      `<p>浏览器能力允许受管 MCP 自带浏览器提供者，并在不接触用户长期凭据的前提下复用 Nova 已建立的南京大学登录态。Agent 仍通过主 MCP 调用浏览器工具；页面遇到南京大学 CAS 登录时，由 Nova 自动完成一次性登录握手。</p><p>职责边界只有两条：Nova 负责身份授权复检、使用 CASTGC 向 CAS 申请绑定精确 <code>serviceUrl</code> 的一次性 ticket，并同步交还握手结果；子 MCP 负责浏览器、页面交互、站点 Cookie 和需要人工处理时的判断。Nova 不运行浏览器，也不提供 iframe、截图或键鼠控制。</p>${codeBlock(
        `Agent ─► nova_call_mcp_tool ─► 受管浏览器 MCP ─► 页面遇到 CAS
                                      │
                                      └─ 返回 novaBrowserLogin 标记
                                                    │
Nova 复检会话、安装、scope、身份属性 ────────────────┘
  ├─ CASTGC 留在 Nova ─► CAS ─► 一次性 ST（绑定精确 serviceUrl）
  ├─ 调用同一 MCP 的 nova_browser_login_handoff
  └─ 返回 completed 或 requires_human`,
        "调用链",
      )}`,
    )}
${docsSection(
  "authorize",
  "注册与授权",
  `<p>浏览器提供者按普通受管 MCP 注册，不向 Nova 写入 headless URL、token 或磁盘目录。注册的 <code>allowed_scopes</code> 和用户的安装 scope 都必须包含 <code>nova-browser:interact</code>。</p>${notice(
    "浏览器能力属于高信任委托：安装后，受信 MCP 可以自动复用用户的南大登录态访问公网 CAS 站点，并可提交表单或修改数据。",
    "warn",
    "高风险能力",
  )}<p>安装时确认一次风险：在控制台勾选确认，或由 Agent 通过 <code>nova_install_mcp</code> 取得 <code>needsUserApproval</code> 后向用户说明并取得同意，再带 <code>userApproved</code> 重新调用。安装按用户和 principal 隔离；每次握手前都会重新检查用户、active 南大会话、MCP 的 <code>published</code> 状态、未撤销安装、安装 scope、OAuth token 覆盖范围和身份属性。</p>`,
)}
${docsSection(
  "marker",
  "登录标记",
  `<p>子 MCP 遇到南京大学 CAS 登录且无法自行完成时，必须在原工具结果的 <code>structuredContent</code> 中返回如下标记，而不是返回错误结果：</p>${codeBlock(
    `{
  "novaBrowserLogin": {
    "version": 1,
    "sessionId": "provider-session-id",
    "serviceUrl": "https://target.example/cas/callback?next=%2Fhome"
  }
}`,
    "structuredContent",
  )}<ul><li>标记只在主 MCP 的 <code>nova_call_mcp_tool</code> 路径被拦截；Nova 校验结构、浏览器会话标识和 <code>serviceUrl</code>，不会把标记或提供者原始文本返回给 Agent。</li><li>标记不是授权凭证。Nova 始终以调用方凭据形成的 <code>AuthContext</code> 为准，不接受标记指定用户、principal、安装或 MCP。</li><li>标记缺失、格式错误、出现在错误结果中或 <code>serviceUrl</code> 不合规时返回 <code>INVALID_INPUT</code>；浏览器能力关闭时也返回同类错误。</li><li><code>sessionId</code> 是提供者自己的浏览器会话标识；<code>serviceUrl</code> 是目标站点实际使用的完整 HTTPS CAS service，不含已有 ticket。</li></ul>`,
)}
${docsSection(
  "handoff",
  "自动握手",
  `<ol><li>Nova 读取 <code>slug</code> 对应的已发布 MCP，并按当前身份重新完成浏览器授权复检。</li><li>同一 Nova 进程按用户、principal、MCP、<code>sessionId</code> 和原始 <code>serviceUrl</code> 合并同时进行的相同握手；合并只存在于这次网络调用期间，不保存批准记录，也不跨调用复用。</li><li>Nova 重新构造该 principal 的当前上下文，再次复检安装、授权和南大会话，使用 CASTGC 向 CAS 申请绑定精确 <code>serviceUrl</code> 的一次性 ticket。</li><li>Nova 通过同一个受管 MCP 调用隐藏工具 <code>nova_browser_login_handoff</code>，传入 <code>sessionId</code>、<code>serviceUrl</code> 和 <code>loginUrl</code>；调用完成后立即清空本地 ticket 引用。</li><li>Nova 把握手结果作为原 <code>nova_call_mcp_tool</code> 的结果同步返回，Agent 无需轮询或保存请求 ID。</li></ol><p><code>nova_list_mcp_tools</code> 会隐藏该握手工具。Agent 直接通过 <code>nova_call_mcp_tool</code> 或 <code>/mcp/&lt;slug&gt;</code> 调用它会被拒绝并返回 <code>ACCESS_DENIED</code>。Nova 不提供登录状态查询工具，也不会产生 <code>pending_approval</code> 或批准链接。</p><p>提供者必须验证会话归属和待登录的 <code>serviceUrl</code>，并在同一浏览器 context 内打开 Nova 签发的 <code>loginUrl</code>。可以在完成后继续原页面操作，但不能暴露 ticket，也不能接受另一个浏览器会话或另一个 <code>serviceUrl</code> 的握手。</p>`,
)}
${docsSection(
  "results",
  "返回结果",
  `<p>登录握手成功并交还给原调用时，Agent 收到：</p>${codeBlock(
    `{
  "status": "completed",
  "mcp": "browser"
}`,
    "completed",
  )}<p>需要用户本人处理验证码、二次验证、同意条款或其他敏感输入时，返回经过脱敏的 <code>requires_human</code>：</p>${codeBlock(
    `{
  "status": "requires_human",
  "mcp": "browser",
  "reason": "目标页面仍包含需要本人处理的敏感字段。"
}`,
    "requires_human",
  )}<p><code>requires_human</code> 是正常工具结果，不是错误。Agent 应向用户转达脱敏后的 <code>reason</code>；<code>completed</code> 表示控制权已回到子 MCP，可继续原页面操作。</p>`,
)}
${docsSection(
  "deployment",
  "部署边界",
  `<p>Nova 不定义浏览器容器，也不共享数据库网络。浏览器 MCP 作为独立服务运行，只通过专用私网向 Nova 提供 MCP 端点。</p><p>参考实现 <code>nova-headless</code> 创建名为 <code>nova-browser</code> 的网络且不发布端口；Nova 的 <code>app</code> 容器接入该网络后，按受管 MCP 注册表中的 <code>upstreamUrl</code> 调用它。提供者需要读取 Nova 的公开 JWKS 来验证短期身份断言，但不需要连接 Nova 数据库，也不接收 CASTGC。</p>`,
)}
${docsSection(
  "security",
  "安全与错误",
  `<ul><li>CASTGC 只留在 Nova 进程内用于 CAS 交互，不进入断言、握手参数、数据库、日志、门户或任何子 MCP。</li><li>service ticket 只在内存中交给同一受管 MCP 的隐藏握手工具，不写入日志、数据库或审计，也不返回 Agent。</li><li><code>serviceUrl</code> 只接受绝对 HTTPS、公共网络目标，不含 userinfo、fragment、控制字符或已有 ticket；回环、私网、链路本地和保留地址字面量直接拒绝。提供者仍须执行 DNS 解析、重定向和实际网络访问检查。</li><li>浏览器、Chromium、页面正文和站点 Cookie 归提供者管理。提供者按 <code>sub</code> 和 <code>agent_id</code> 隔离 context，不共享 Cookie 或 localStorage，不向 Agent 返回原始 DOM、Cookie、密码或 ticket；页面内容始终是不可信数据。</li><li>需要验证码、二次验证、同意条款等敏感输入时返回 <code>requires_human</code>，不尝试代填；<code>reason</code> 去除 URL、ticket 和控制字符并限制长度。</li></ul>${dataTable(
    ["HTTP", "code", "触发条件"],
    [
      ["400", "<code>INVALID_INPUT</code>", "标记缺失或格式错误、浏览器能力未启用、serviceUrl 无效"],
      ["403", "<code>NO_ACTIVE_SESSION</code>", "握手时南京大学会话已失效"],
      ["403", "<code>ACCESS_DENIED</code>", "浏览器能力未授权、安装已撤销，或直接调用隐藏握手工具"],
      ["404", "<code>NOT_FOUND</code>", "MCP 不存在或未发布"],
      ["424", "<code>UPSTREAM_UNAVAILABLE</code>", "CAS 或浏览器提供者不可用、超时或返回异常"],
    ],
  )}`,
    )}`,
    input,
  );
}

export function renderDocsFileDelivery(input: DocsPageInput): string {
  const base = input.baseUrl.replace(/\/$/, "");
  const flow = `子 MCP ── file token ──► Nova 文件控制面 ──► Box 专用资料库
   │                              │
   └──── 文件直传 Box ◄───────────┘
                                  │
                     Nova 签发单文件下载链接
                                  │
                   本地 Agent ◄── Box 直接下载`;
  return renderDocsPage(
    "file-delivery",
    `${docsSection(
      "flow",
      "交付流程",
      `<p>Nova 在用户登录时开通个人 Box 专用资料库。受管 MCP 获得文件交付授权后，可以为单次交付创建固定目录和目录级上传链接；文件正文由子 MCP 直接上传到 Box，再由本地 Agent 直接从 Box 下载。Nova 只处理元数据，不接收、不缓存、不代理文件字节。</p>${codeBlock(flow, "数据流")}`,
    )}
${docsSection(
  "base",
  "调用约定",
  `<p>子 MCP 需要在自身部署配置中保存 Nova 公共 origin。当前页面对应的 origin 是 <code>${escapeHtml(base)}</code>；Nova 不会在工具请求或响应中另传 base URL。文件控制面的三个完整端点为：</p>${codeBlock(
    `POST   ${base}/nova/v1/file-deliveries
POST   ${base}/nova/v1/file-deliveries/<deliveryId>/download
DELETE ${base}/nova/v1/file-deliveries/<deliveryId>`,
    "完整端点",
  )}<p>所有请求都携带 <code>Authorization: Bearer &lt;file token&gt;</code>。只有创建交付需要 <code>Content-Type: application/json</code> 和 JSON 请求体；下载与删除端点不接受请求体。</p><p>除 <code>204</code> 外，成功响应均为 JSON，并直接返回下方示例中的顶层字段，没有 <code>ok</code>、<code>data</code> 或 <code>result</code> 包装；只有错误响应使用 <code>error</code> 对象。控制面响应均带 <code>Cache-Control: private, no-store</code>。</p>`,
)}
${docsSection(
      "token",
      "文件凭证",
      `<p>安装包含文件交付能力时，Nova 在代理到子 MCP 的请求中增加 <code>X-Nova-File-Token</code> 请求头。上游调用文件控制面时把它放入 <code>Authorization: Bearer &lt;file token&gt;</code>。</p>${codeBlock(
        `X-Nova-File-Token: <file token>
Authorization: Bearer <file token>`,
        "HTTP",
      )}<p>file token 固定 5 分钟有效，audience 绑定到文件控制面，scope 固定为 <code>nova-file:deliver</code>，身份绑定到用户、principal、MCP 和安装。它不能访问 <code>/mcp</code> 或数据面。每次请求都会重新检查 active 南大会话、安装、scope、MCP 状态和 Box 连接；不要把 token 写入日志或交给浏览器。</p>`,
    )}
${docsSection(
  "create",
  "1. 创建交付",
  `${codeBlock(
    `POST ${base}/nova/v1/file-deliveries
Authorization: Bearer <file token>
Content-Type: application/json

{
  "filename": "Ch08.1 Graph - Representation and Traversal.pdf"
}`,
    "请求",
  )}<p>创建端点只接受 JSON 元数据，不接受 multipart、文件流、base64 或任意 URL。缺少 <code>filename</code>、包含未声明字段、请求体不是 JSON 对象或语法错误时返回 <code>400 INVALID_INPUT</code>；非 JSON 的 <code>Content-Type</code> 返回 <code>415 UNSUPPORTED_MEDIA_TYPE</code>。</p>${codeBlock(
    `HTTP/1.1 201 Created
Content-Type: application/json; charset=utf-8
Cache-Control: private, no-store

{
  "deliveryId": "fd_...",
  "filename": "Ch08.1 Graph - Representation and Traversal.pdf",
  "upload": {
    "url": "https://box.nju.edu.cn/seafhttp/upload-api/...",
    "method": "POST",
    "formField": "file",
    "fields": {
      "parent_dir": "/nova-deliveries/fd_.../"
    },
    "expiresAt": "2026-12-22T02:05:00.000Z"
  }
}`,
    "响应 201",
  )}${dataTable(
    ["字段", "类型", "说明"],
    [
      ["<code>deliveryId</code>", "<code>string</code>", "不透明交付 ID；后续下载和删除路径必须原样使用"],
      ["<code>filename</code>", "<code>string</code>", "经 NFC 规范化并去除首尾空白后的文件名"],
      ["<code>upload.url</code>", "<code>string</code>", "Box 目录级上传链接，直接向该绝对 URL 发起 multipart POST"],
      ["<code>upload.method</code>", "<code>\"POST\"</code>", "上传方法"],
      ["<code>upload.formField</code>", "<code>string</code>", "文件字段名，当前固定为 <code>file</code>"],
      ["<code>upload.fields</code>", "<code>Record&lt;string, string&gt;</code>", "必须原样放入 multipart 表单的全部字段；当前包含 <code>parent_dir</code>"],
      ["<code>upload.expiresAt</code>", "<code>string</code>", "上传链接预期过期时间，ISO 8601；实际以 Box 配置为准"],
    ],
  )}<p>创建响应只包含上传能力，不包含下载链接。创建后不要等待 Nova 回传上传状态；Nova 不提供 <code>/complete</code> 或其他完成确认端点。</p>`,
)}
${docsSection(
  "upload",
  "2. 上传文件",
  `<p>子 MCP 直接向响应中的 <code>upload.url</code> 发送 <code>multipart/form-data</code> 请求，文件字节不经过 Nova：</p><ul><li>把 <code>upload.fields</code> 中的每个键值作为普通表单字段提交；当前 <code>parent_dir</code> 必须是 multipart 表单字段，不能只放在 URL query 中，也不能改写为其他路径。</li><li>添加文件部分，字段名使用 <code>upload.formField</code>（当前为 <code>file</code>），文件部分的 filename 必须与创建响应中的 <code>filename</code> 完全一致；否则后续下载端点按该路径查询时会得到 <code>404 NOT_FOUND</code>。</li><li><code>upload.url</code> 已由 Box 授权；不要把 Nova 的 file token、Cookie 或其他认证头发给 Box。</li></ul><p>文件名经 NFC 规范化并去除首尾空白，拒绝空名、<code>.</code>、<code>..</code>、路径分隔符、控制字符和超过 255 字节的名称。Nova 不检查上传是否完成，也不校验文件是否存在、大小或摘要；上传失败、过慢或文件名变化由子 MCP、Box 和用户承担。上传失败时子 MCP 应在自己的工具结果中报错；需要继续时可以新建交付并重新上传。</p>`,
)}
${docsSection(
  "download",
  "3. 获取下载链接",
  `${codeBlock(
    `POST ${base}/nova/v1/file-deliveries/<deliveryId>/download
Authorization: Bearer <file token>`,
    "请求（无请求体）",
  )}<p>上传完成后调用下载端点。Nova 按 <code>/nova-deliveries/&lt;deliveryId&gt;/&lt;filename&gt;</code> 向 Box 申请单文件下载链接；文件不存在，或交付不存在、已过期、不属于当前调用方时返回 <code>404 NOT_FOUND</code>。</p>${codeBlock(
    `HTTP/1.1 200 OK
Content-Type: application/json; charset=utf-8
Cache-Control: private, no-store

{
  "deliveryId": "fd_...",
  "filename": "Ch08.1 Graph - Representation and Traversal.pdf",
  "download": {
    "url": "https://box.nju.edu.cn/seafhttp/files/...",
    "method": "GET",
    "expiresAt": "2026-12-22T02:05:00.000Z",
    "singleUse": true
  }
}`,
    "响应 200",
  )}${dataTable(
    ["字段", "类型", "说明"],
    [
      ["<code>deliveryId</code>", "<code>string</code>", "对应创建响应的交付 ID"],
      ["<code>filename</code>", "<code>string</code>", "交付文件名"],
      ["<code>download.url</code>", "<code>string</code>", "Box 单文件下载链接，交给本地 Agent 直接 GET"],
      ["<code>download.method</code>", "<code>\"GET\"</code>", "下载方法"],
      ["<code>download.expiresAt</code>", "<code>string</code>", "链接预期过期时间，ISO 8601"],
      ["<code>download.singleUse</code>", "<code>true</code>", "按单次有效处理，下载失败或过期后重新申请"],
    ],
  )}<p>下载链接在交付仍有效时可以再次调用该端点重新签发。交付在创建 30 分钟后过期；过期后需重新创建交付并再次上传文件。</p>`,
)}
${docsSection(
  "handoff",
  "4. 交给本地 Agent",
  `<p>Nova 只提供上述 HTTP 控制面，不提供名为下载的 MCP 工具，也不直接联系本地 Agent。子 MCP 应在自己的一个工具调用中依次完成创建、上传和申请下载链接，再把 <code>download.url</code> 作为普通 MCP 工具结果返回给本地 Agent。</p>${codeBlock(
    `已生成下载链接：
[Ch08.1 Graph - Representation and Traversal.pdf](https://box.nju.edu.cn/seafhttp/files/...)
有效期至：2026-12-22T02:05:00.000Z`,
    "子 MCP 工具结果示例（文本）",
  )}<p>本地 Agent 直接对 <code>download.url</code> 发起 GET，不携带 file token、Nova Cookie 或 <code>Authorization</code>，也不经过 Nova。子 MCP 只应把下载所需的 <code>url</code>、<code>filename</code> 和 <code>expiresAt</code> 暴露给本地 Agent，不要把 file token、上传链接或 <code>parent_dir</code> 放进工具结果。</p><p>如果本地 Agent 下载失败或链接过期，且交付仍在 30 分钟有效期内，子 MCP 可以再次调用下载端点取得新链接。每次返回给本地 Agent 的链接都应立即下载，不要缓存或重复使用。</p>`,
)}
${docsSection(
  "cleanup",
  "5. 结束交付",
  `${codeBlock(
    `DELETE ${base}/nova/v1/file-deliveries/<deliveryId>
Authorization: Bearer <file token>`,
    "请求（无请求体）",
  )}<p>下载完成或工具结束后，子 MCP 可以调用删除端点立即释放 Box 目录。成功返回 <code>204 No Content</code> 且响应体为空，不要尝试解析 JSON：</p>${codeBlock(
    `HTTP/1.1 204 No Content
Cache-Control: private, no-store`,
    "响应 204",
  )}<p>到期清理也会删除目录。删除失败时 Nova 会保留待清理状态，并通过重试租约由后台继续清理；删除后上传链接因目录不存在而失效，下载链接随文件删除失效。Box 删除的目录可能进入回收站，但目录会立即失效。</p>`,
)}
${docsSection(
      "errors",
      "错误语义",
      `<p>错误响应固定为以下 JSON 形状，没有其他包装：</p>${codeBlock(
        `{
  "error": {
    "code": "BOX_NOT_CONNECTED",
    "message": "Box 文件交付尚未开通或授权已失效，请重新登录 Nova。",
    "requestId": "3b8f2d2e-..."
  }
}`,
        "错误响应",
      )}${dataTable(
        ["HTTP", "code", "含义"],
        [
          ["400", "<code>INVALID_INPUT</code>", "元数据缺失、格式错误或请求体非法"],
          ["401", "<code>AUTH_REQUIRED</code>", "file token 缺失、无效或过期"],
          ["403", "<code>ACCESS_DENIED</code>", "会话、安装、身份或 MCP 状态不满足"],
          ["403", "<code>SCOPE_REQUIRED</code>", "安装未授予文件交付能力"],
          ["404", "<code>NOT_FOUND</code>", "交付不存在、已过期、不属于当前调用方或 Box 中无文件"],
          ["405", "<code>METHOD_NOT_ALLOWED</code>", "端点不支持该 HTTP 方法"],
          ["415", "<code>UNSUPPORTED_MEDIA_TYPE</code>", "请求不是 JSON 元数据或包含不支持的正文"],
          ["413", "<code>PAYLOAD_TOO_LARGE</code>", "JSON 元数据请求体超过上限"],
          ["424", "<code>BOX_NOT_CONNECTED</code>", "用户 Box 未开通或库级凭证失效"],
          ["424", "<code>UPSTREAM_UNAVAILABLE</code>", "Box 暂时不可用或返回异常"],
          ["500", "<code>INTERNAL</code>", "未分类错误，不泄露内部细节"],
        ],
      )}<p>调用方应按 HTTP 状态和稳定的 <code>error.code</code> 分支，不要解析 <code>message</code>；排障时记录 <code>requestId</code>。Nova 不展示 Box 上游响应、Box 凭证或文件内容。</p>`,
    )}`,
    input,
  );
}

function apiMeta(resource: DataResourceDescriptor): string {
  const params =
    resource.params.length === 0
      ? "无"
      : resource.params
          .map((param) => `<code>${escapeHtml(param)}</code>`)
          .join(", ");
  return `<dl class="api-meta">
  <div><dt>请求路径</dt><dd><code>/nju/v1/resources/${escapeHtml(resource.namespace)}/${escapeHtml(resource.resource)}</code></dd></div>
  <div><dt>参数</dt><dd>${params}</dd></div>
  <div><dt>Schema</dt><dd><code>${escapeHtml(resource.schema)}</code> v${escapeHtml(String(resource.version))}</dd></div>
  <div><dt>Scope</dt><dd><code>${escapeHtml(resource.scope)}</code></dd></div>
</dl>`;
}

function schemaTable(resource: DataResourceDescriptor): string {
  if (resource.schemaFields.length === 0) {
    return `<p class="empty-hint">当前 schema 没有字段说明。</p>`;
  }
  return dataTable(
    ["字段", "类型", "说明"],
    resource.schemaFields.map((field) => [
      `<code>data.${escapeHtml(field.path)}</code>`,
      `<code>${escapeHtml(field.type)}</code>`,
      escapeHtml(field.description),
    ]),
  );
}

export function renderDocsApi(input: DocsPageInput): string {
  const resources =
    input.resources.length === 0
      ? `<p class="empty-hint">当前没有已发布的数据接口。</p>`
      : `<ul class="doc-index">${input.resources
          .map(
            (resource) =>
              `<li>${linkRow(apiResourcePath(resource), `${resource.namespace}/${resource.resource}`, resource.description)}</li>`,
          )
          .join("")}</ul>`;
  const special = `<ul class="doc-index">${SPECIAL_API_PAGES
    .map((item) => `<li>${linkRow(item.path, item.title, item.description)}</li>`)
    .join("")}</ul>`;
  return renderDocsPage(
    "api",
    `${docsSection(
      "overview",
      "概览",
      `<p>API 分两类：标准数据资源按 namespace/resource 分页，特殊接口是文件交付和浏览器访问这两条独立能力链。</p>`,
    )}
${docsSection(
  "special",
  "特殊接口",
  special,
    )}
${docsSection(
  "resources",
  "数据资源",
  resources,
)}
${docsSection(
  "envelope",
  "响应信封",
  codeBlock(
    `{
  "schema": "nju.<namespace>.<resource>",
  "version": 1,
  "resource": "nju://<namespace>/<resource>",
  "retrievedAt": "2026-11-30T02:00:00.000Z",
  "data": {}
}`,
    "JSON",
  ) +
    `<p><code>data</code> 的字段由对应的 schema 定义。信封字段固定为 <code>schema</code>、<code>version</code>、<code>resource</code>、<code>retrievedAt</code> 和 <code>data</code>；字符串或数值缺失时按 schema 的默认值返回。</p>`,
    )}`,
    input,
  );
}

export function renderDocsApiResource(
  input: DocsPageInput,
  namespace: string,
  resourceName: string,
): string | null {
  const resource = input.resources.find(
    (item) => item.namespace === namespace && item.resource === resourceName,
  );
  if (!resource) return null;
  const page = apiResourceMeta(resource);
  const envelope = JSON.stringify(
    {
      schema: resource.schema,
      version: resource.version,
      resource: `nju://${resource.namespace}/${resource.resource}`,
      retrievedAt: "2026-11-30T02:00:00.000Z",
      data: resource.dataExample,
    },
    null,
    2,
  );
  return renderDocsPage(
    page.id,
    `${docsSection(
      "request",
      "请求",
      `<p>使用 data token 调用；参数必须与注册表声明一致，未声明的参数会被拒绝。</p>${apiMeta(resource)}`,
    )}
${docsSection(
  "schema",
  "数据结构",
  `<p><code>${escapeHtml(resource.schema)}</code> v${escapeHtml(String(resource.version))} 定义 <code>data</code> 的以下字段。</p>${schemaTable(resource)}`,
)}
${docsSection(
  "envelope",
  "响应信封",
  `${codeBlock(envelope, "JSON")}<p>以下示例展示完整响应；<code>data</code> 的字段含义见上方数据结构。</p>`,
    )}`,
    input,
    page,
  );
}

export function renderDocsRegistration(input: DocsPageInput): string {
  return renderDocsPage(
    "registration",
    `${docsSection(
      "parameters",
      "注册参数",
      `<p>开发完成后，把以下信息交给 Nova 管理员注册。注册只写网关配置，不需要修改 Nova 代码。</p>${dataTable(
        ["参数", "要求"],
        [
          ["<code>slug</code>", "稳定标识，小写字母、数字和连字符；对外路径为 <code>/mcp/&lt;slug&gt;</code>，全局唯一"],
          ["<code>name</code>", "用户可见名称"],
          ["<code>audience</code>", "身份断言的 audience，全局唯一，通常与 slug 相同"],
          ["<code>upstream_url</code>", "Streamable HTTP 地址，必须使用 HTTPS 且从 Nova 服务可达"],
          ["<code>allowed_scopes</code>", "允许申请的数据、文件或浏览器能力上限；数据 scope 必须来自已发布 resource"],
          ["<code>description</code>", "目录中的功能摘要"],
          ["<code>required_attributes</code>", "可选身份属性白名单；省略表示只要求已登录"],
        ],
      )}`,
    )}
${docsSection(
  "upstream",
  "上游要求",
  `<ul><li>需要数据时，上游从 <code>X-Nova-Data-Token</code> 读取数据凭证，并在工具执行期间调用数据面。</li><li>安装包含文件交付能力时，上游从 <code>X-Nova-File-Token</code> 读取文件凭证，调用文件控制面并把文件直接传到 Box；文件正文不得回传 Nova。</li><li>安装包含浏览器能力时，上游在工具结果中返回 <code>novaBrowserLogin</code> 标记；Nova 会回调同一 MCP 的隐藏 <code>nova_browser_login_handoff</code> 工具并把结果同步返回原调用，详见<a href="/docs/browser-access">浏览器访问</a>。</li><li>不要依赖客户端原始 <code>Authorization</code>、Cookie 或长期 token。</li><li>不要记录或转发客户端凭据、断言、data token、file token 或 service ticket。</li><li>身份断言只用于确认用户和 principal，不携带数据、文件正文或长期凭证。</li></ul>`,
    )}
${docsSection(
  "verification",
  "连接检查",
  `<p>注册前确认上游 <code>initialize</code> 和 <code>tools/list</code> 可用。注册完成后，客户端通过 <code>/mcp/&lt;slug&gt;</code> 连接，并在控制台完成安装。</p>`,
    )}`,
    input,
  );
}
