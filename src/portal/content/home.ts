/**
 * Homepage copy.
 *
 * The page is written like a product landing page: what a user can do first,
 * then the technical details developers need. Rendering stays in pages.ts.
 */
export const homeContent = {
  metaTitle: '把南大身份带进 MCP',
  eyebrow: 'NOVA · 南京大学 MCP 网关',
  headline: '让 MCP 认识你的南大身份',
  intro:
    '用南大账号登录一次，就能把校历、通知、图书馆这些 MCP 装进你的 Agent。Nova 负责和学校统一身份认证打交道；下游服务只会收到一张短期凭证，看不到你的密码，也拿不到你的登录态。',
  primaryAction: {
    label: '浏览可用 MCP',
    href: '#catalog',
  },
  endpointLabel: 'MCP 端点',
  catalog: {
    id: 'catalog',
    eyebrow: 'MCP CATALOG',
    title: '可用 MCP',
    intro: '选一个服务，装到你正在用的 Agent 或 OAuth 客户端。每个客户端单独授权，互不影响。',
    emptyTitle: '还没有发布 MCP',
    emptyBody:
      '管理员完成注册后，服务会自动出现在这里。如果你正在接入自己的 MCP，下面的开发者部分有完整说明。',
    installLabel: '安装到客户端',
    loginToInstallLabel: '登录后安装',
    scopesLabel: '权限',
    noScopeLabel: '无额外权限',
    policyLabel: '需要身份属性',
  },
  developer: {
    eyebrow: 'FOR MCP DEVELOPERS',
    title: '接入不用自己处理登录',
    intro:
      '下游 MCP 只要验证 Nova 签发的短期 JWT。用户登录、CASTGC 保管、按 Agent 授权，都交给网关。',
    points: [
      {
        title: '独立端点',
        body: '每个 MCP 都有自己的地址，注册后即可访问，不用改网关代码。',
      },
      {
        title: '标准 OAuth',
        body: '支持动态客户端注册和 PKCE，常见 MCP Host 可以直接连接。',
      },
      {
        title: '可验证身份',
        body: '用 JWKS 验签，读取 sub、nju_sub、scope 和 agent_id。',
      },
    ],
    link: {
      label: '阅读接入文档',
      href: '/docs',
    },
  },
} as const;
