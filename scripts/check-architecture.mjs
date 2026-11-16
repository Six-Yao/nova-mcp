#!/usr/bin/env node
/**
 * Lightweight architecture guard.
 *
 * The module contracts are enforced by convention, so this script makes the
 * convention executable:
 *   1. cross-module imports must go through `<module>/api.js`;
 *   2. modules may only depend on the layers allowed below;
 *   3. `pg` may only be imported by the persistence module;
 *   4. the module graph must stay acyclic;
 *   5. every module has an `api.ts` and every `src/` directory is registered.
 *
 * It intentionally parses `from '...'` imports rather than adding a dependency
 * on the TypeScript compiler API. Dynamic imports are not used in this tree.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const srcRoot = join(root, 'src');
const modules = ['core', 'persistence', 'auth', 'oauth', 'portal', 'mcp', 'server'];

const allowed = {
  core: [],
  persistence: ['core'],
  auth: ['core', 'persistence'],
  oauth: ['core', 'persistence', 'portal'],
  portal: ['core', 'auth'],
  mcp: ['core', 'auth', 'oauth'],
  server: ['core', 'auth', 'oauth', 'portal', 'mcp'],
};

const errors = [];

// Every declared module must expose exactly one public facade. A missing
// api.ts would silently turn internal files into the de-facto public surface.
for (const name of modules) {
  if (!existsSync(join(srcRoot, name, 'api.ts'))) {
    errors.push(`src/${name}/api.ts is missing`);
  }
}

const files = [];
function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full);
    else if (full.endsWith('.ts')) files.push(full);
  }
}
walk(srcRoot);

const moduleOf = (file) => relative(srcRoot, file).split(sep)[0];
const edges = new Set();

for (const file of files) {
  const owner = moduleOf(file);
  if (!modules.includes(owner) && file !== join(srcRoot, 'index.ts')) continue;
  const text = readFileSync(file, 'utf8');
  const imports = [...text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(
    (match) => match[1],
  );
  for (const specifier of imports) {
    if (!specifier.startsWith('.')) {
      if (specifier === 'pg' && owner !== 'persistence') {
        errors.push(`${relative(root, file)}: only persistence may import pg`);
      }
      continue;
    }
    const target = resolve(file, '..', specifier);
    const relativeTarget = relative(srcRoot, target);
    const targetModule = relativeTarget.split(sep)[0];
    if (!modules.includes(targetModule)) {
      if (relativeTarget === 'index.ts') {
        errors.push(`${relative(root, file)}: modules must not import src/index.ts`);
      }
      continue;
    }
    if (targetModule === owner || file === join(srcRoot, 'index.ts')) continue;
    const expected = join('src', targetModule, 'api.js');
    const normalized = relative(root, target).split(sep).join('/');
    if (normalized !== expected) {
      errors.push(
        `${relative(root, file)}: cross-module import must use src/${targetModule}/api.js (got ${specifier})`,
      );
      continue;
    }
    if (!allowed[owner]?.includes(targetModule)) {
      errors.push(
        `${relative(root, file)}: ${owner} -> ${targetModule} is not an allowed dependency`,
      );
      continue;
    }
    edges.add(`${owner}->${targetModule}`);
  }
}

// A new top-level directory is a new boundary. Make the author register it
// and choose its dependencies instead of silently growing the shared kernel.
for (const entry of readdirSync(srcRoot)) {
  const full = join(srcRoot, entry);
  if (!statSync(full).isDirectory() || modules.includes(entry)) continue;
  const nested = [];
  const collect = (dir) => {
    for (const child of readdirSync(dir)) {
      const childFull = join(dir, child);
      if (statSync(childFull).isDirectory()) collect(childFull);
      else if (childFull.endsWith('.ts')) nested.push(childFull);
    }
  };
  collect(full);
  if (nested.length > 0) errors.push(`unregistered module directory: src/${entry}`);
}

// Module graph cycle check.
const graph = Object.fromEntries(modules.map((name) => [name, []]));
for (const edge of edges) {
  const [from, to] = edge.split('->');
  graph[from].push(to);
}
const visiting = new Set();
const visited = new Set();
function visit(name, stack) {
  if (visiting.has(name)) {
    errors.push(`module cycle: ${[...stack, name].join(' -> ')}`);
    return;
  }
  if (visited.has(name)) return;
  visiting.add(name);
  for (const next of graph[name]) visit(next, [...stack, name]);
  visiting.delete(name);
  visited.add(name);
}
for (const name of modules) visit(name, []);

if (errors.length > 0) {
  console.error('architecture check failed:');
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

console.log(
  `architecture ok: ${files.length} files, ${edges.size} module edges, ${modules.length} modules`,
);
