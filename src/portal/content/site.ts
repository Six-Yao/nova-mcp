/**
 * Public site shell copy.
 *
 * Keep page copy here rather than inside layout/render functions. This module
 * is data only: no HTML, no conditionals, no calls to the service layer.
 */
export const siteContent = {
  name: 'Nova',
  tagline: '南京大学 MCP 网关',
  footerLead: 'Nova · 南京大学 MCP 网关',
  footerNote: '密码只用于登录；CASTGC 仅加密保存在服务端。',
  nav: {
    home: 'MCP 目录',
    docs: '开发者文档',
    dashboard: '控制台',
    login: '登录',
  },
} as const;
