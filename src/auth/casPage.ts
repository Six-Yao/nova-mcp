export interface ParsedLoginPage {
  action: string;
  fields: Record<string, string>;
  salt?: string;
  execution?: string;
  captchaSwitch?: string;
  message?: string;
  hasPasswordForm: boolean;
}

export type CasTicketValidation =
  | {
      status: "valid";
      username: string;
      attributes: Record<string, string[]>;
    }
  | {
      status: "invalid";
      code: string;
      message: string;
    };

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

export function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      safeCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      safeCodePoint(Number.parseInt(dec, 10)),
    )
    .replace(/&([a-z]+);/gi, (whole, name: string) =>
      ENTITIES[name.toLowerCase()] ?? whole,
    );
}

function safeCodePoint(code: number): string {
  try {
    return String.fromCodePoint(code);
  } catch {
    return "";
  }
}

export function stripTags(html: string): string {
  return decodeEntities(
    html
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
      .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|li|tr|h\d)>/gi, "\n")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

/**
 * HTML attribute parser that tolerates unquoted values, arbitrary ordering and
 * boolean attributes such as bare `disabled` or `checked`.
 */
export function parseAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const body = tag
    .replace(/^<\s*\/?\s*[^\s>/]+/, "")
    .replace(/\/?>\s*$/, "");
  const re =
    /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(body)) !== null) {
    const name = match[1]?.toLowerCase();
    if (!name) continue;
    const value = match[2] ?? match[3] ?? match[4];
    attrs[name] = value === undefined ? "" : decodeEntities(value);
  }
  return attrs;
}

function findPasswordForm(html: string): string | undefined {
  const formRe = /<form\b[^>]*>[\s\S]*?<\/form>/gi;
  let fallback: string | undefined;
  let match: RegExpExecArray | null;
  while ((match = formRe.exec(html)) !== null) {
    const form = match[0];
    const openTag = /^<form\b[^>]*>/i.exec(form)?.[0] ?? "";
    if (/\bid\s*=\s*["']pwdFromId["']/i.test(openTag)) return form;
    if (
      /\bname\s*=\s*["']password["']/i.test(form) &&
      !/\bname\s*=\s*["']passwordText["']/i.test(form)
    ) {
      fallback ??= form;
    }
  }
  return fallback;
}

const MAX_CAS_MESSAGE = 300;

function cleanCasText(value: string): string | undefined {
  const text = stripTags(value).replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.length > MAX_CAS_MESSAGE ? `${text.slice(0, MAX_CAS_MESSAGE)}…` : text;
}

function elementTextById(html: string, id: string): string | undefined {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `<([a-z0-9]+)\\b[^>]*\\bid\\s*=\\s*["']${escaped}["'][^>]*>([\\s\\S]*?)<\\/\\1>`,
    "gi",
  );
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const text = match[2] ? cleanCasText(match[2]) : undefined;
    if (text) return text;
  }
  return undefined;
}

function elementTextByClass(
  html: string,
  className: string,
): string | undefined {
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `<([a-z0-9]+)\\b[^>]*\\bclass\\s*=\\s*["'][^"']*\\b${escaped}\\b[^"']*["'][^>]*>([\\s\\S]*?)<\\/\\1>`,
    "gi",
  );
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const text = match[2] ? cleanCasText(match[2]) : undefined;
    if (text) return text;
  }
  return undefined;
}

/**
 * Copy the message CAS itself rendered. This is display text only: Nova does
 * not infer a failure kind from it.
 */
export function extractCasMessage(html: string): string | undefined {
  const direct =
    elementTextById(html, "showErrorTip") ??
    elementTextById(html, "errorMsg") ??
    elementTextByClass(html, "errmsg") ??
    elementTextByClass(html, "error-message");
  if (direct) return direct;

  const tip = elementTextByClass(html, "no-access-or-registered-tip");
  const desc = elementTextByClass(html, "no-access-or-registered-desc");
  if (tip && desc) return `${tip}：${desc}`;
  return tip ?? desc;
}

export function parseLoginPage(
  html: string,
  pageUrl: string,
): ParsedLoginPage {
  const form = findPasswordForm(html);
  const hasPasswordForm = form !== undefined;
  const source = form ?? html;
  const openTag = /^<form\b[^>]*>/i.exec(source)?.[0] ?? "";
  const formAttrs = openTag ? parseAttributes(openTag) : {};

  const fields: Record<string, string> = {};
  const inputRe = /<input\b[^>]*>/gi;
  let inputMatch: RegExpExecArray | null;
  while ((inputMatch = inputRe.exec(source)) !== null) {
    const attrs = parseAttributes(inputMatch[0]);
    const name = attrs.name;
    if (!name) continue;
    if (name === "passwordText") continue;
    if (attrs.disabled !== undefined) continue;
    const type = (attrs.type ?? "text").toLowerCase();
    if (["button", "reset", "file", "image"].includes(type)) continue;
    if (
      (type === "checkbox" || type === "radio") &&
      attrs.checked === undefined
    ) {
      continue;
    }
    fields[name] = attrs.value ?? "";
  }

  const saltInput =
    /<input\b[^>]*\bid\s*=\s*["']pwdEncryptSalt["'][^>]*>/i.exec(html);
  let salt = saltInput ? parseAttributes(saltInput[0]).value : undefined;
  if (!salt) {
    const saltScript =
      /pwdDefaultEncryptSalt\s*=\s*["']([^"']+)["']/i.exec(html);
    salt = saltScript?.[1];
  }

  const captchaSwitch =
    /captchaSwitch\s*=\s*["']?(\d+)/i.exec(html)?.[1];
  const message = extractCasMessage(html);

  let action = pageUrl;
  if (formAttrs.action) {
    try {
      action = new URL(formAttrs.action, pageUrl).href;
    } catch {
      action = pageUrl;
    }
  }

  return {
    action,
    fields,
    ...(salt ? { salt } : {}),
    ...(fields.execution ? { execution: fields.execution } : {}),
    ...(captchaSwitch ? { captchaSwitch } : {}),
    ...(message ? { message } : {}),
    hasPasswordForm,
  };
}

export function hasLoginForm(html: string): boolean {
  return (
    /id\s*=\s*["']pwdFromId["']/i.test(html) ||
    /name\s*=\s*["']passwordText["']/i.test(html)
  );
}

/** Extract a client-side redirect (meta refresh or a literal location assignment). */
export function extractRedirect(
  html: string,
  baseUrl: string,
): string | undefined {
  const metaRe = /<meta\b[^>]*>/gi;
  let metaMatch: RegExpExecArray | null;
  while ((metaMatch = metaRe.exec(html)) !== null) {
    const attrs = parseAttributes(metaMatch[0]);
    if ((attrs["http-equiv"] ?? "").toLowerCase() !== "refresh") continue;
    const content = attrs.content ?? "";
    const urlMatch = /url\s*=\s*['"]?([^'";]+)/i.exec(content);
    if (urlMatch?.[1]) {
      const resolved = safeHttpUrl(urlMatch[1].trim(), baseUrl);
      if (resolved) return resolved;
    }
  }

  const patterns = [
    /(?:window\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']/i,
    /location\.replace\s*\(\s*["']([^"']+)["']\s*\)/i,
    /location\.assign\s*\(\s*["']([^"']+)["']\s*\)/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (!match?.[1]) continue;
    const resolved = safeHttpUrl(match[1], baseUrl);
    if (resolved) return resolved;
  }
  return undefined;
}

function safeHttpUrl(candidate: string, baseUrl: string): string | undefined {
  try {
    const url = new URL(candidate, baseUrl);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

export function extractTicket(
  url: string | null | undefined,
): string | undefined {
  if (!url) return undefined;
  try {
    const ticket = new URL(url).searchParams.get("ticket");
    return ticket?.startsWith("ST-") ? ticket : undefined;
  } catch {
    return undefined;
  }
}

export function parseTicketResponse(xml: string): CasTicketValidation {
  const failure =
    /<(?:cas:)?authenticationFailure\b([^>]*)>([\s\S]*?)<\/(?:cas:)?authenticationFailure>/i.exec(
      xml,
    );
  if (failure) {
    const attrs = parseAttributes(`<x ${failure[1] ?? ""}>`);
    return {
      status: "invalid",
      code: attrs.code ?? "INVALID_TICKET",
      message: decodeEntities(stripTags(failure[2] ?? "")).slice(0, 500),
    };
  }

  const success =
    /<(?:cas:)?authenticationSuccess\b[^>]*>([\s\S]*?)<\/(?:cas:)?authenticationSuccess>/i.exec(
      xml,
    );
  if (!success) {
    return {
      status: "invalid",
      code: "UNKNOWN_RESPONSE",
      message:
        "CAS did not return an authenticationSuccess or authenticationFailure element.",
    };
  }

  const block = success[1] ?? "";
  const userMatch = /<(?:cas:)?user>([\s\S]*?)<\/(?:cas:)?user>/i.exec(block);
  if (!userMatch?.[1]) {
    return {
      status: "invalid",
      code: "INVALID_RESPONSE",
      message: "CAS authenticationSuccess did not contain a user element.",
    };
  }

  const attributes: Record<string, string[]> = {};
  const attributesBlock =
    /<(?:cas:)?attributes>([\s\S]*?)<\/(?:cas:)?attributes>/i.exec(block)?.[1];
  if (attributesBlock) {
    const valueRe =
      /<(?:cas:)?([A-Za-z0-9_.-]+)(?:\s[^>]*)?>([\s\S]*?)<\/(?:cas:)?\1>/g;
    let match: RegExpExecArray | null;
    while ((match = valueRe.exec(attributesBlock)) !== null) {
      const key = match[1];
      if (!key) continue;
      addAttribute(
        attributes,
        key,
        decodeEntities(stripTags(match[2] ?? "")).trim(),
      );
    }
  }

  const legacyRe = /<(?:cas:)?attribute\b([^>]*?)\/?>/gi;
  let legacy: RegExpExecArray | null;
  while ((legacy = legacyRe.exec(block)) !== null) {
    const attrs = parseAttributes(`<x ${legacy[1] ?? ""}>`);
    if (!attrs.name) continue;
    addAttribute(
      attributes,
      attrs.name,
      decodeEntities(attrs.value ?? "").trim(),
    );
  }

  return {
    status: "valid",
    username: decodeEntities(stripTags(userMatch[1])).trim(),
    attributes,
  };
}

function addAttribute(
  attributes: Record<string, string[]>,
  key: string,
  value: string,
): void {
  if (!value) return;
  const existing = attributes[key];
  if (existing === undefined) {
    attributes[key] = [value];
  } else if (!existing.includes(value)) {
    existing.push(value);
  }
}
