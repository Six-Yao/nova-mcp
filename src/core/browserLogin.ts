import { isIP } from "node:net";
import { AppError } from "./errors.js";
import type { BrowserLoginMarker } from "./domain.js";

const MAX_SERVICE_URL_LENGTH = 4096;
const SESSION_ID_PATTERN = /^[\x21-\x7e]{1,200}$/;

function privateIpv4(address: string): boolean {
  const [first = 0, second = 0, third = 0] = address.split(".").map(Number);
  return (
    first === 0 ||
    first === 10 ||
    first === 127 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 192 && second === 0) ||
    (first === 192 && second === 88 && third === 99) ||
    (first === 198 && second === 51 && third === 100) ||
    (first === 203 && second === 0 && third === 113) ||
    (first === 198 && (second === 18 || second === 19)) ||
    first >= 224
  );
}

function ipv6Bytes(address: string): number[] | null {
  const halves = address.split("%")[0]?.split("::") ?? [];
  if (halves.length > 2) return null;
  const parse = (part: string): number[] | null => {
    if (!part) return [];
    const groups: number[] = [];
    for (const token of part.split(":")) {
      if (token.includes(".")) {
        const ipv4 = token.split(".").map(Number);
        if (
          ipv4.length !== 4 ||
          ipv4.some((value) => !Number.isInteger(value) || value < 0 || value > 255)
        ) {
          return null;
        }
        groups.push((ipv4[0]! << 8) | ipv4[1]!, (ipv4[2]! << 8) | ipv4[3]!);
        continue;
      }
      if (!/^[0-9a-f]{1,4}$/i.test(token)) return null;
      groups.push(Number.parseInt(token, 16));
    }
    return groups;
  };
  const head = parse(halves[0] ?? "");
  const tail = halves.length === 2 ? parse(halves[1] ?? "") : [];
  if (!head || !tail) return null;
  if (halves.length === 1 && head.length !== 8) return null;
  if (head.length + tail.length > 8) return null;
  return (halves.length === 2
    ? [...head, ...Array<number>(8 - head.length - tail.length).fill(0), ...tail]
    : head
  ).flatMap((group) => [(group >> 8) & 0xff, group & 0xff]);
}

function privateIpv6(address: string): boolean {
  const bytes = ipv6Bytes(address.toLowerCase());
  if (!bytes) return true;
  if (bytes.every((byte) => byte === 0)) return true;
  if (bytes.slice(0, 15).every((byte) => byte === 0) && bytes[15] === 1) return true;
  if (bytes[0] === 0xfc || bytes[0] === 0xfd) return true;
  if (bytes[0] === 0xfe || bytes[0] === 0xff) return true;
  const mapped =
    bytes.slice(0, 10).every((byte) => byte === 0) &&
    bytes[10] === 0xff &&
    bytes[11] === 0xff;
  const embedded =
    bytes.slice(0, 12).every((byte) => byte === 0) ||
    (bytes[0] === 0x00 &&
      bytes[1] === 0x64 &&
      bytes[2] === 0xff &&
      bytes[3] === 0x9b &&
      bytes.slice(4, 12).every((byte) => byte === 0));
  if ((mapped || embedded) && privateIpv4(bytes.slice(12).join("."))) return true;
  return (
    (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) ||
    (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x02) ||
    (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) ||
    (bytes[0] === 0x20 && bytes[1] === 0x02)
  );
}

function privateAddress(address: string): boolean {
  const normalized = address.toLowerCase().replace(/^\[|\]$/g, "");
  const version = isIP(normalized);
  if (version === 4) return privateIpv4(normalized);
  if (version === 6) return privateIpv6(normalized);
  return false;
}

function invalidServiceUrl(): AppError {
  return new AppError("INVALID_INPUT", "浏览器登录目标地址无效。");
}

export function validateBrowserServiceUrl(raw: unknown): URL {
  if (
    typeof raw !== "string" ||
    raw.length === 0 ||
    raw.length > MAX_SERVICE_URL_LENGTH ||
    raw !== raw.trim() ||
    /[\u0000-\u001f\u007f]/.test(raw)
  ) {
    throw invalidServiceUrl();
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw invalidServiceUrl();
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (
    url.protocol !== "https:" ||
    !hostname ||
    url.username ||
    url.password ||
    url.hash ||
    url.port === "0" ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    privateAddress(hostname) ||
    [...url.searchParams.keys()].some((key) => key.toLowerCase() === "ticket")
  ) {
    throw invalidServiceUrl();
  }
  return url;
}

export function parseBrowserLoginMarker(raw: unknown): BrowserLoginMarker {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new AppError("INVALID_INPUT", "浏览器登录请求标记无效。");
  }
  const value = raw as Record<string, unknown>;
  if (
    value.version !== 1 ||
    typeof value.sessionId !== "string" ||
    !SESSION_ID_PATTERN.test(value.sessionId)
  ) {
    throw new AppError("INVALID_INPUT", "浏览器登录请求标记无效。");
  }
  const serviceUrl =
    typeof value.serviceUrl === "string" ? value.serviceUrl : "";
  const service = validateBrowserServiceUrl(serviceUrl);
  return {
    version: 1,
    sessionId: value.sessionId,
    serviceUrl,
    origin: service.origin,
  };
}
