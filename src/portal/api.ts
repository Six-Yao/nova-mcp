export * from "./cookie.js";
export type { PageUser } from "./layout.js";
export type { DashboardInput, InstallationView } from "./pages/dashboard.js";
export type { AppPageInput, HomePageInput } from "./pages/home.js";
export type { ConsentPageInput } from "./pages/auth.js";
export type { DocsPageInput } from "./pages/docs.js";
export { renderApp, renderErrorPage, renderHome } from "./pages/home.js";
export { renderDashboard } from "./pages/dashboard.js";
export { renderConsent, renderLogin } from "./pages/auth.js";
export {
  renderDocsApi,
  renderDocsApiResource,
  renderDocsBrowserAccess,
  renderDocsData,
  renderDocsFileDelivery,
  renderDocsIdentity,
  renderDocsOverview,
  renderDocsQuickStart,
  renderDocsRegistration,
} from "./pages/docs.js";
