/**
 * Developer documentation copy and examples.
 *
 * Static prose lives here; pages.ts only turns it into HTML. Backticks in the
 * text are rendered as inline code, so technical terms stay readable in source.
 */
export interface DocsTerm {
  label: string;
  value: string;
}

export interface DocsContent {
  metaTitle: string;
  eyebrow: string;
  headline: string;
  intro: string;
  toc: Array<{ label: string; href: string }>;
  endpoint: {
    id: string;
    title: string;
    intro: string;
    terms: DocsTerm[];
    config: string;
    copyLabel: string;
  };
  identity: {
    id: string;
    title: string;
    intro: string;
    terms: DocsTerm[];
    note: string;
    code: string;
    codeLabel: string;
  };
  install: {
    id: string;
    title: string;
    intro: string;
    steps: string[];
    note: string;
  };
}

interface DocsInput {
  mcpUrl: string;
  basePath: string;
  exampleSlug: string;
  exampleAudience: string;
  exampleScope: string;
}

export function docsContent(input: DocsInput): DocsContent {
  const base = new URL(input.mcpUrl).origin;
  const scopeCheck = input.exampleScope
    ? `\nif (!String(payload.scope ?? "").split(" ").includes(${JSON.stringify(input.exampleScope)})) {\n  throw new Error("forbidden");\n}`
    : '';
  const config = JSON.stringify(
    {
      mcpServers: {
        [input.exampleSlug]: {
          type: 'http',
          url: `${base}${input.basePath}/${input.exampleSlug}`,
        },
      },
    },
    null,
    2,
  );

  return {
    metaTitle: '开发者文档',
    eyebrow: 'DEVELOPER GUIDE',
    headline: '把 MCP 接到 Nova',
    intro:
      'Nova 负责登录、授权和转发。你的 MCP 只要验证一份短期 JWT，不用处理 CAS、CASTGC 或用户密码。',
    toc: [
      { label: '端点', href: '#endpoint' },
      { label: '身份断言', href: '#identity' },
      { label: '安装与撤销', href: '#install' },
    ],
    endpoint: {
      id: 'endpoint',
      title: '1. 端点',
      intro:
        '每个受管 MCP 都有自己的地址。客户端访问这个地址，Nova 校验安装关系后转发到你的服务。',
      terms: [
        {
          label: '受管 MCP',
          value: `\`${base}${input.basePath}/<slug>\``,
        },
        {
          label: 'OAuth 元数据',
          value: `\`${base}/.well-known/oauth-authorization-server\``,
        },
        {
          label: 'JWKS',
          value: `\`${base}/.well-known/nova-jwks.json\``,
        },
        {
          label: '身份断言',
          value:
            '网关在上游请求中注入 `Authorization: Bearer <JWT>` 和 `X-Nova-MCP-Slug`；客户端原始的 OAuth token、Cookie、CASTGC 都不会转发。',
        },
      ],
      config,
      copyLabel: '复制 JSON',
    },
    identity: {
      id: 'identity',
      title: '2. 验证身份断言',
      intro:
        '断言使用 Ed25519（`EdDSA`）签名，默认 5 分钟，最长 1 小时。请校验签名、`iss`、`aud`、`exp` 和 `scope`，不要只解码 payload。',
      terms: [
        {
          label: '`iss`',
          value: `Nova 公共地址（\`${base}\`）`,
        },
        {
          label: '`sub`',
          value: 'Nova 用户 ID，稳定但不可反查',
        },
        {
          label: '`aud`',
          value: '该 MCP 注册时配置的 audience',
        },
        {
          label: '`agent_id`',
          value:
            '持久 Agent ID；OAuth 客户端为 `oauth:<client_id>`。同一用户的不同 Agent 不会共享授权',
        },
        {
          label: '`scope`',
          value:
            '空格分隔；是管理员允许的 scope 与该客户端安装 scope 交集的子集，调用方可以请求更窄的集合',
        },
        {
          label: '`nju_sub`',
          value: '南京大学统一身份认证账号',
        },
        {
          label: '`nju.auth_time` / `acr`',
          value: '南京大学登录时间与认证上下文',
        },
      ],
      note:
        'Agent 也可以在 Nova 的 MCP 工具中调用 `nova_identity_assertion`，但它只能为已注册且已安装的 audience 签发断言，不能指定任意受众或越权 scope。',
      code: `// 下游伪代码，使用 jose
import { importJWK, jwtVerify } from "jose";

const jwks = await fetch("${base}/.well-known/nova-jwks.json").then((r) => r.json());
const { payload } = await jwtVerify(
  bearer,
  async (header) => {
    const jwk = jwks.keys.find((key) => key.kid === header.kid);
    if (!jwk) throw new Error("unknown kid");
    return importJWK(jwk, "EdDSA");
  },
  { issuer: "${base}", audience: ${JSON.stringify(input.exampleAudience)} },
);${scopeCheck}`,
      codeLabel: '复制示例',
    },
    install: {
      id: 'install',
      title: '3. 安装、授权与撤销',
      intro: `授权按客户端隔离：同一个用户可以把 \`${input.exampleSlug}\` 装给 Agent A，而不装给 Agent B。网关会在每个请求上重新检查安装记录和身份属性。`,
      steps: [
        '用户在门户首页选择 MCP，安装到某个持久 Agent 或 OAuth 客户端。',
        '客户端发起 OAuth；Nova 把 OAuth 客户端当作独立 principal，不使用账号级共享权限。',
        '网关校验南京大学会话、身份属性、安装关系和 scope，然后签发短期断言并转发。',
        '用户点击卸载：安装记录立即失效，网关同时删除这个 principal 在该 MCP 上的代理会话；下一次请求返回 403。',
      ],
      note:
        '管理员通过 `npm run mcp:register -- --slug ...` 注册或更新受管 MCP。注册信息只进入数据库，不需要改网关代码。',
    },
  };
}
