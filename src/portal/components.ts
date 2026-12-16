import {
  escapeHtml,
  type Agent,
  type OAuthClientGrantView,
  type PrincipalKind,
} from "../core/api.js";

export type NoticeTone = "info" | "ok" | "warn" | "error";

export interface PrincipalOption {
  kind: PrincipalKind;
  id: string;
  primary: string;
  secondary: string | null;
  value: string;
}

export function arrowIcon(): string {
  return `<svg class="arrow" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M4 10h11m-4-4 4 4-4 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

export function linkRow(
  href: string,
  title: string,
  description: string | null,
  trailing = "",
): string {
  return `<a class="link-row" href="${href}"><span class="link-row-text"><strong class="link-row-title">${escapeHtml(title)}</strong>${description ? `<span class="link-row-desc">${escapeHtml(description)}</span>` : ""}</span>${trailing}</a>`;
}

export function notice(
  message: string,
  tone: NoticeTone = "info",
  title?: string,
): string {
  const heading = title ? `<strong>${escapeHtml(title)}</strong>` : "";
  return `<div class="notice${tone === "info" ? "" : ` ${tone}`}" role="${tone === "error" ? "alert" : "status"}">${heading}${escapeHtml(message)}</div>`;
}

export function statusTag(
  active: boolean,
  activeText: string,
  inactiveText: string,
): string {
  return `<span class="tag ${active ? "ok" : "bad"}">${escapeHtml(active ? activeText : inactiveText)}</span>`;
}

export function codeBlock(code: string, label?: string): string {
  if (!label) return `<pre><code>${escapeHtml(code)}</code></pre>`;
  return `<div class="code-card"><div class="code-label">${escapeHtml(label)}</div><pre><code>${escapeHtml(code)}</code></pre></div>`;
}

export function dataTable(headers: string[], rows: string[][]): string {
  const head = headers.map((header) => `<th scope="col">${escapeHtml(header)}</th>`).join("");
  const body = rows
    .map(
      (row) =>
        `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`,
    )
    .join("");
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

export function sectionHead(
  title: string,
  description?: string,
  id?: string,
): string {
  return `<div class="section-head"${id ? ` id="${escapeHtml(id)}"` : ""}><h2>${escapeHtml(title)}</h2>${description ? `<p>${escapeHtml(description)}</p>` : ""}</div>`;
}

export function pageHeader(
  title: string,
  lead?: string,
  eyebrow?: string,
): string {
  return `${eyebrow ? `<p class="eyebrow">${escapeHtml(eyebrow)}</p>` : ""}<h1>${escapeHtml(title)}</h1>${lead ? `<p class="lead">${escapeHtml(lead)}</p>` : ""}`;
}

export function buildPrincipals(
  agents: readonly Agent[],
  clients: readonly OAuthClientGrantView[],
): PrincipalOption[] {
  return [
    ...agents.map((agent) => ({
      kind: "agent" as const,
      id: agent.id,
      primary: agent.clientName,
      secondary: null,
      value: `agent:${agent.id}`,
    })),
    ...clients.map((client) => {
      const secondary =
        client.deviceLabel.trim().toLowerCase() ===
        client.clientName.trim().toLowerCase()
          ? null
          : client.clientName;
      return {
        kind: "oauth_client" as const,
        id: client.clientId,
        primary: client.deviceLabel,
        secondary,
        value: `oauth_client:${client.clientId}`,
      };
    }),
  ];
}

export function findPrincipal(
  principals: readonly PrincipalOption[],
  kind: PrincipalKind,
  id: string,
): PrincipalOption | null {
  return (
    principals.find((principal) => principal.kind === kind && principal.id === id) ??
    null
  );
}

export function principalName(principal: PrincipalOption): string {
  if (!principal.secondary) return escapeHtml(principal.primary);
  return `${escapeHtml(principal.primary)}<span>${escapeHtml(principal.secondary)}</span>`;
}

export function identityRow(
  name: string,
  detail: string | null,
  action = "",
): string {
  return `<div class="identity"><div><strong>${name}</strong>${detail ? `<span>${escapeHtml(detail)}</span>` : ""}</div>${action}</div>`;
}
