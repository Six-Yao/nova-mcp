import { access, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();
const DOCS = path.join(ROOT, "docs");

const REQUIRED_SECTIONS: Record<string, string[]> = {
  "architecture.md": [
    "## 是什么",
    "## 边界与依赖",
    "## 关键决策",
    "## 曾经否决的方案",
  ],
  "managed-mcp.md": [
    "## 是什么",
    "## 契约",
    "## 安全与错误",
    "## 曾经否决的方案",
  ],
  "browser-access.md": [
    "## 是什么",
    "## 契约",
    "## 安全与错误",
    "## 曾经否决的方案",
  ],
  "file-delivery.md": [
    "## 是什么",
    "## 契约",
    "## 安全与错误",
    "## 曾经否决的方案",
  ],
  "mcp-catalog.md": [
    "## 是什么",
    "## 契约",
    "## 安全与错误",
    "## 曾经否决的方案",
  ],
  "oauth-grants.md": [
    "## 是什么",
    "## 契约",
    "## 安全与错误",
    "## 曾经否决的方案",
  ],
  "data-plane.md": [
    "## 是什么",
    "## 契约",
    "## 安全与错误",
    "## 曾经否决的方案",
  ],
  "data-adapters.md": [
    "## 是什么",
    "## 契约",
    "## 安全与错误",
    "## 曾经否决的方案",
  ],
  "portal-ui.md": [
    "## 是什么",
    "## 页面职责",
    "## 代码组织",
    "## 交互契约",
    "## 视觉规则",
    "## 安全与隐私",
    "## 非目标",
    "## 曾经否决的方案",
  ],
  "invariants.md": [
    "## 是什么",
    "## 密钥与持久化",
    "## 会话",
    "## OAuth",
    "## 受管 MCP",
    "## 浏览器能力",
    "## 数据面",
    "## 数据库",
    "## MCP / HTTP",
    "## 曾经否决的方案",
  ],
};

const TITLES: Record<string, string> = {
  "architecture.md": "Architecture",
  "managed-mcp.md": "Managed MCP",
  "browser-access.md": "Browser Access",
  "file-delivery.md": "File Delivery",
  "mcp-catalog.md": "MCP Catalog",
  "oauth-grants.md": "OAuth Grants",
  "data-plane.md": "Data Plane",
  "data-adapters.md": "Data Adapters",
  "portal-ui.md": "Portal UI",
  "invariants.md": "Invariants",
};

const failures: string[] = [];

interface Frontmatter {
  fields: Map<string, string>;
  lists: Map<string, string[]>;
}

function parseFrontmatter(source: string, file: string): Frontmatter | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(source);
  if (!match?.[1]) {
    failures.push(`${file}: missing frontmatter`);
    return null;
  }
  const fields = new Map<string, string>();
  const lists = new Map<string, string[]>();
  let listKey: string | null = null;
  for (const line of match[1].split(/\r?\n/)) {
    if (/^\s+-\s+/.test(line) && listKey) {
      lists.get(listKey)?.push(line.replace(/^\s+-\s+/, "").trim());
      continue;
    }
    const field = /^([A-Za-z_]+):\s*(.*)$/.exec(line);
    if (!field?.[1]) continue;
    const value = field[2] ?? "";
    if (value === "") {
      listKey = field[1];
      lists.set(listKey, []);
    } else {
      fields.set(field[1], value.trim());
      listKey = null;
    }
  }
  return { fields, lists };
}

function nonEmptySection(source: string, heading: string): boolean {
  const start = source.indexOf(`${heading}\n`);
  if (start < 0) return false;
  const bodyStart = start + heading.length + 1;
  const next = source.indexOf("\n## ", bodyStart);
  const body = source.slice(bodyStart, next < 0 ? undefined : next);
  return body.trim().length > 0;
}

async function checkLinks(source: string, file: string): Promise<void> {
  for (const match of source.matchAll(/\]\(([^)]+)\)/g)) {
    const target = match[1]?.trim();
    if (!target || target.startsWith("#") || /^[a-z]+:/i.test(target)) continue;
    const pathname = target.split("#")[0]?.split("?")[0];
    if (!pathname) continue;
    const resolved = path.resolve(path.dirname(path.join(DOCS, file)), pathname);
    try {
      await access(resolved);
    } catch {
      failures.push(`${file}: broken relative link ${target}`);
    }
  }
}

const statuses = new Map<string, string>();

for (const [file, required] of Object.entries(REQUIRED_SECTIONS)) {
  const source = await readFile(path.join(DOCS, file), "utf8");
  const frontmatter = parseFrontmatter(source, file);
  if (!frontmatter) continue;
  const status = frontmatter.fields.get("status");
  const date = frontmatter.fields.get("date");
  if (!status || !["target", "contract", "current"].includes(status)) {
    failures.push(`${file}: invalid status`);
  } else {
    statuses.set(file, status);
  }
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    failures.push(`${file}: invalid date`);
  }
  const title = source.split(/\r?\n/).find((line) => line.startsWith("# "));
  if (title !== `# ${TITLES[file]}`) {
    failures.push(`${file}: title must be # ${TITLES[file]}`);
  }
  for (const heading of required) {
    if (!nonEmptySection(source, heading)) {
      failures.push(`${file}: missing or empty section ${heading}`);
    }
  }
  const code = frontmatter.lists.get("code") ?? [];
  const planned = frontmatter.lists.get("planned_code") ?? [];
  if (status === "current") {
    if (planned.length > 0) failures.push(`${file}: current must not use planned_code`);
    if (code.length === 0) failures.push(`${file}: current must list code`);
    for (const entry of code) {
      try {
        await access(path.join(ROOT, entry));
      } catch {
        failures.push(`${file}: code path does not exist: ${entry}`);
      }
    }
  } else if (planned.length === 0) {
    failures.push(`${file}: target/contract must list planned_code`);
  }
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(source)) {
    failures.push(`${file}: contains a private key`);
  }
  if (/\bCASTGC=[A-Za-z0-9+/=_-]{8,}/.test(source)) {
    failures.push(`${file}: contains a CASTGC value`);
  }
  await checkLinks(source, file);
}

const readme = await readFile(path.join(DOCS, "README.md"), "utf8");
const readmeRows = new Map<string, string>();
for (const line of readme.split(/\r?\n/)) {
  const cells = line.split("|").map((cell) => cell.trim());
  if (cells.length < 4) continue;
  const nameCell = cells[1] ?? "";
  const statusCell = cells[2] ?? "";
  const name = /^`([^`]+)`$/.exec(nameCell)?.[1];
  if (name) readmeRows.set(name.replace(/^docs\//, ""), statusCell);
}
for (const [file, status] of statuses) {
  const actual = readmeRows.get(file);
  if (!actual) {
    failures.push(`docs/README.md: missing status row for ${file}`);
  } else if (actual !== status) {
    failures.push(`docs/README.md: status for ${file} is ${actual}, expected ${status}`);
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
} else {
  console.log("docs check passed");
}
