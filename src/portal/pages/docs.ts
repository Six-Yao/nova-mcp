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
    id: "browser",
    path: "/docs/browser",
    title: "浏览器能力",
    description: "专用 MCP 的受控网页交互。",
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
      items: [API_OVERVIEW, ...resources.map(apiResourcePage)],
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
    ...resources.map(apiResourcePage),
  ];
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
  data: {
    ...CONTRACT_PAGES[1]!,
    toc: [
      { id: "endpoints", title: "端点" },
      { id: "discovery", title: "资源发现" },
      { id: "errors", title: "错误语义" },
    ],
  },
  browser: {
    ...CONTRACT_PAGES[2]!,
    toc: [
      { id: "enable", title: "启用条件" },
      { id: "endpoints", title: "端点与动作" },
      { id: "limits", title: "限制与回收" },
      { id: "security", title: "安全边界" },
    ],
  },
  api: {
    ...API_OVERVIEW,
    toc: [
      { id: "overview", title: "概览" },
      { id: "resources", title: "资源列表" },
      { id: "envelope", title: "响应信封" },
    ],
  },
  registration: {
    ...CONTRACT_PAGES[3]!,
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
  const apiTrail = pageId.startsWith("api-")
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
    API_OVERVIEW,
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
  `<p>推荐顺序是快速开始 → 身份与授权 → 数据面 → API → 注册受管 MCP。每一页只解释当前步骤需要知道的边界，完整协议以仓库中的契约文档为准。</p>`,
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
  `<p>客户端会打开 Nova 授权页。登录南京大学统一身份认证后，确认请求方名称并填写设备备注。授权页整体授予本次请求的范围，不提供逐项勾选。</p>${notice("设备备注用于区分同名客户端的不同设备或工作区；重新授权会更新备注。", "info")}`,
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
  `<p>数据 scope 按数据域划分，例如 <code>nju-academic:read</code> 覆盖该域内已发布的数据资源。<code>nju-browser:interact</code> 是独立的高风险能力 scope，不对应任何数据 resource，只对专用 Browser MCP 生效。受管 MCP 注册时声明的 <code>allowed_scopes</code> 是能力上限；Agent 安装整体授予上限，OAuth 安装授予客户端已授权范围与上限的交集。</p><p>用户在授权页整体确认范围，不逐项选择 resource；浏览器能力还需要单独主动勾选风险确认。上游仍应按工具实际需要调用数据面。</p>`,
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
  `<p>Nova 把短期 data token 放在 <code>X-Nova-Data-Token</code> 请求头转发给上游。调用数据面时，上游把它放进 <code>Authorization: Bearer</code>。data token 只用于数据面，不能访问 <code>/mcp</code>。</p>`,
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

export function renderDocsBrowser(input: DocsPageInput): string {
  return renderDocsPage(
    "browser",
    `${docsSection(
      "enable",
      "启用条件",
      `<p>浏览器能力默认关闭，只有部署启用后才可用。启用时只对一个专用 Browser MCP 开放，slug 由 <code>NOVA_BROWSER_MCP_SLUG</code> 指定；其他 MCP 即使声明了同名 scope 也不能创建会话。</p><p>能力 scope 为 <code>nju-browser:interact</code>，它授予的是以当前用户身份浏览已批准页面的能力上限，不是数据 resource。安装或 OAuth 授权时，用户必须主动勾选高风险说明，默认不勾选；未确认时不能完成安装或授权。</p>${notice("该能力可以执行点击、填写和提交，可能修改学校系统中的数据。由此产生的操作和后果由用户承担。", "info")}`,
    )}
${docsSection(
  "endpoints",
  "端点与动作",
  `${codeBlock(
    `POST   /nju/v1/browser/sessions
POST   /nju/v1/browser/sessions/:id/actions
DELETE /nju/v1/browser/sessions/:id
Authorization: Bearer <browser token>`,
    "HTTP",
  )}<p>Nova 在代理请求时向上游注入 <code>X-Nova-Browser-Token</code>。Browser MCP 调用浏览器端点时，把它放进 <code>Authorization: Bearer</code>。browser token 与 data token 分离，只能访问浏览器端点。</p><p>所有动作走同一端点，支持 <code>navigate</code>、<code>click</code>、<code>fill</code>、<code>press</code>、<code>wait</code> 和 <code>snapshot</code>。动作载荷是声明式 JSON，不接受脚本、CDP、任意请求头或调用方指定的 origin 列表。<code>snapshot</code> 返回最终 URL、标题、DOM、文本和元素引用；导航后旧引用失效，需要重新 snapshot。</p>${dataTable(
    ["错误码", "HTTP", "含义"],
    [
      ["<code>BROWSER_DISABLED</code>", "403", "部署未启用浏览器能力"],
      ["<code>SCOPE_REQUIRED</code>", "403", "缺少 <code>nju-browser:interact</code>"],
      ["<code>URL_NOT_ALLOWED</code>", "403", "URL 或重定向不在允许 origin"],
      ["<code>BROWSER_SESSION_EXPIRED</code>", "410", "会话已过期或已关闭"],
      ["<code>WAIT_TIMEOUT</code>", "504", "等待条件超时"],
      ["<code>RESPONSE_TOO_LARGE</code>", "413", "snapshot 超过响应上限"],
      ["<code>RATE_LIMITED</code>", "429", "超过动作或会话限额"],
      ["<code>BROWSER_UNAVAILABLE</code>", "502", "浏览器服务不可用"],
    ],
  )}`,
    )}
${docsSection(
  "limits",
  "限制与回收",
  `<p>每个用户同时最多一个会话；会话最大寿命 15 分钟，空闲 3 分钟后回收，每会话最多 100 个动作，单次动作超时 30 秒，单次 snapshot 最多 4 MiB。Nova 在会话存活期间发送心跳，浏览器服务超过 90 秒没有收到动作或心跳时视为控制面失联并回收。</p><p>卸载 MCP、撤销 OAuth 授权、退出登录或南大会话失效时，所有关联会话立即关闭，不等待自然过期。子 MCP 的退出信号只是优化，TTL、心跳和空闲回收始终生效。</p>`,
    )}
${docsSection(
  "security",
  "安全边界",
  `<ul><li>子 MCP 永远拿不到 CASTGC、门户 Cookie、<code>Set-Cookie</code> 或上游响应头。</li><li>只允许配置过的南大 origin，页面子请求、重定向和跨 origin 导航都会复检；不支持任意公网 URL。</li><li>浏览器服务运行在独立容器和私有网络，不连接数据库，也不读取 Nova master key。</li><li>会话使用临时 context，不持久化 profile；结束后删除 Cookie 和本地存储。</li><li>DOM 是第三方不可信 HTML。MCP 如果把它渲染到自己的页面，必须自行清洗。</li><li>审计只记录动作类型、URL、网络请求元数据、耗时和错误码，不记录表单值或 DOM 正文。</li></ul>`,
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
  return renderDocsPage(
    "api",
    `${docsSection(
      "overview",
      "概览",
      `<p>API 按资源分页。每个页面列出请求路径、参数、字段结构和响应信封；未注册的 resource 不会出现在这里。</p>`,
    )}
${docsSection(
  "resources",
  "资源列表",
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
          ["<code>allowed_scopes</code>", "允许申请的能力上限：数据 scope 只能使用已发布 resource 的 scope；<code>nju-browser:interact</code> 只授予专用 Browser MCP"],
          ["<code>description</code>", "目录中的功能摘要"],
          ["<code>required_attributes</code>", "可选身份属性白名单；省略表示只要求已登录"],
        ],
      )}`,
    )}
${docsSection(
  "upstream",
  "上游要求",
  `<ul><li>上游必须从 <code>X-Nova-Data-Token</code> 读取数据凭证，并在工具执行期间调用数据面。</li><li>不要依赖客户端原始 <code>Authorization</code>、Cookie 或长期 token。</li><li>不要记录或转发客户端凭据、断言或 data token。</li><li>身份断言只用于确认用户和 principal，不携带数据正文。</li></ul>`,
    )}
${docsSection(
  "verification",
  "连接检查",
  `<p>注册前确认上游 <code>initialize</code> 和 <code>tools/list</code> 可用。注册完成后，客户端通过 <code>/mcp/&lt;slug&gt;</code> 连接，并在控制台完成安装。</p>`,
    )}`,
    input,
  );
}
