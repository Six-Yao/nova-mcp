import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import type { DataResourceDescriptor } from "../src/core/api.js";

const ROOT = process.cwd();
const ADAPTERS = path.join(ROOT, "src/data/adapters");
const DOC = path.join(ROOT, "docs/data-plane.md");
const START = "<!-- data-resources:begin -->";
const END = "<!-- data-resources:end -->";

async function resources(): Promise<DataResourceDescriptor[]> {
  const files = (await readdir(ADAPTERS, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .sort((left, right) => left.name.localeCompare(right.name));
  const all: DataResourceDescriptor[] = [];
  for (const file of files) {
    const module = (await import(
      pathToFileURL(path.join(ADAPTERS, file.name)).href
    )) as { RESOURCES?: unknown };
    if (!Array.isArray(module.RESOURCES)) {
      throw new Error(`${file.name}: must export RESOURCES`);
    }
    all.push(...(module.RESOURCES as DataResourceDescriptor[]));
  }
  return all.sort(
    (left, right) =>
      left.namespace.localeCompare(right.namespace) ||
      left.resource.localeCompare(right.resource),
  );
}

function paramsOf(resource: DataResourceDescriptor): string {
  return resource.params.length === 0
    ? "—"
    : resource.params.map((param) => `\`${param}\``).join(", ");
}

function renderTable(descriptors: DataResourceDescriptor[]): string {
  const rows = descriptors.map(
    (resource) =>
      `| \`${resource.namespace}/${resource.resource}\` | \`${resource.scope}\` | ${paramsOf(resource)} | \`${resource.schema}\` v${resource.version} | ${resource.description} |`,
  );
  return [
    START,
    "| resource | scope | params | schema | 功能 |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    END,
  ].join("\n");
}

const source = await readFile(DOC, "utf8");
const start = source.indexOf(START);
const end = source.indexOf(END);
if (start < 0 || end < start) {
  throw new Error("docs/data-plane.md: missing data resource markers");
}
const expected = renderTable(await resources());
const next = source.slice(0, start) + expected + source.slice(end + END.length);

if (process.argv.includes("--check")) {
  if (source !== next) {
    console.error("data resource docs are stale; run npm run docs:data");
    process.exitCode = 1;
  } else {
    console.log("data resource docs passed");
  }
} else {
  await writeFile(DOC, next);
  console.log("data resource docs updated");
}
