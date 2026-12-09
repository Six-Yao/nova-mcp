import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");
const MODULES = [
  "core",
  "persistence",
  "auth",
  "oauth",
  "portal",
  "mcp",
  "data",
  "browser",
  "server",
] as const;

const ALLOWED: Record<string, ReadonlySet<string>> = {
  core: new Set(),
  persistence: new Set(["core"]),
  auth: new Set(["core", "persistence"]),
  oauth: new Set(["core", "persistence", "portal"]),
  portal: new Set(["core", "auth"]),
  mcp: new Set(["core", "auth", "oauth"]),
  data: new Set(["core", "persistence"]),
  browser: new Set(["core"]),
  server: new Set(["core", "auth", "oauth", "portal", "mcp", "data", "browser"]),
};

const failures: string[] = [];

async function listTsFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listTsFiles(absolute)));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      files.push(absolute);
    }
  }
  return files;
}

function moduleOf(absolutePath: string): string | null {
  const relative = path.relative(SRC, absolutePath);
  if (relative.startsWith("..")) return null;
  const first = relative.split(path.sep)[0];
  return first && MODULES.includes(first as (typeof MODULES)[number]) ? first : null;
}

function importSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  const pattern =
    /(?:import\s+(?:type\s+)?[^"'`]*?from\s*|import\s*\(\s*|require\s*\(\s*)["']([^"']+)["']/g;
  for (const match of source.matchAll(pattern)) {
    if (match[1]) specifiers.push(match[1]);
  }
  return specifiers;
}

function resolveImport(fromFile: string, specifier: string): string | null {
  if (specifier.startsWith(".")) {
    const base = path.resolve(path.dirname(fromFile), specifier);
    return base.endsWith(".js") ? base.slice(0, -3) + ".ts" : base;
  }
  if (specifier.startsWith("src/")) {
    return path.join(ROOT, specifier.replace(/^src\//, "src/").replace(/\.js$/, ".ts"));
  }
  return null;
}

const files = await listTsFiles(SRC);
const graph = new Map<string, Set<string>>();

for (const file of files) {
  const source = await readFile(file, "utf8");
  const owner = moduleOf(file);
  if (!owner) continue;
  const targets = graph.get(owner) ?? new Set<string>();
  graph.set(owner, targets);

  if (owner !== "persistence" && /from\s+["']pg["']/.test(source)) {
    failures.push(`${path.relative(ROOT, file)}: pg may only be imported by persistence`);
  }
  if (
    owner !== "persistence" &&
    /\b(?:SELECT|INSERT\s+INTO|UPDATE\s+nova\.|DELETE\s+FROM|CREATE\s+TABLE)\b/.test(source)
  ) {
    failures.push(`${path.relative(ROOT, file)}: SQL may only live in persistence`);
  }

  for (const specifier of importSpecifiers(source)) {
    const resolved = resolveImport(file, specifier);
    if (!resolved) continue;
    const targetModule = moduleOf(resolved);
    if (!targetModule || targetModule === owner) continue;
    targets.add(targetModule);

    if (!ALLOWED[owner]?.has(targetModule)) {
      failures.push(
        `${path.relative(ROOT, file)}: ${owner} may not import ${targetModule}`,
      );
    }

    const expectedApi = path.join(SRC, targetModule, "api.ts");
    if (path.normalize(resolved) !== path.normalize(expectedApi)) {
      failures.push(
        `${path.relative(ROOT, file)}: cross-module import must target ${targetModule}/api.ts`,
      );
    }
  }
}

function visit(start: string, node: string, seen: Set<string>): boolean {
  if (node === start && seen.size > 0) return true;
  if (seen.has(node)) return false;
  seen.add(node);
  for (const next of graph.get(node) ?? []) {
    if (visit(start, next, new Set(seen))) return true;
  }
  return false;
}

for (const moduleName of MODULES) {
  if (visit(moduleName, moduleName, new Set())) {
    failures.push(`module cycle involving ${moduleName}`);
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`architecture check passed (${files.length} source files)`);
}
