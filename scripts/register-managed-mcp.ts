#!/usr/bin/env node
/**
 * Register or update one managed MCP.
 *
 * Example:
 *   npm run mcp:register -- \
 *     --slug calendar --name 校历 --audience calendar \
 *     --url https://calendar.example.edu/mcp \
 *     --scopes calendar:read,calendar:write \
 *     --attributes '{"affiliation":["student","faculty"]}'
 */
import { Logger, loadConfig } from '../src/core/api.js';
import {
  Store,
  assertDatabaseProvisioned,
  createPool,
  pingDatabase,
} from '../src/persistence/api.js';

const USAGE = `用法:
  npm run mcp:register -- --slug <slug> --name <名称> --audience <aud> --url <upstream>
    [--description <说明>] [--scopes scope1,scope2] [--attributes '<json>']
    [--status published|disabled]

--attributes 是 JSON 对象，值可以是字符串或字符串数组。每个键都必须在
nova.users.identity 中匹配至少一个值；省略表示只要求已登录。
`;

interface Options {
  slug: string;
  name: string;
  audience: string;
  url: string;
  description: string;
  scopes: string[];
  attributes: Record<string, string[]>;
  status: 'published' | 'disabled';
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args) {
    process.stdout.write(USAGE);
    return;
  }
  const config = loadConfig(process.env);
  const logger = new Logger(config.logLevel);
  const pool = createPool(config, logger);
  try {
    await pingDatabase(pool);
    await assertDatabaseProvisioned(pool);
    const store = new Store(pool);
    const record = await store.upsertManagedMcp({
      slug: args.slug,
      name: args.name,
      description: args.description,
      audience: args.audience,
      upstreamUrl: args.url,
      allowedScopes: args.scopes,
      requiredAttributes: args.attributes,
      status: args.status,
    });
    await store.recordEvent({
      eventType: 'managed_mcp_register',
      outcome: 'info',
      detail: {
        managedMcpId: record.id,
        slug: record.slug,
        audience: record.audience,
        status: record.status,
      },
    });
    process.stdout.write(
      `${JSON.stringify(
        {
          id: record.id,
          slug: record.slug,
          name: record.name,
          audience: record.audience,
          upstreamUrl: record.upstreamUrl,
          allowedScopes: record.allowedScopes,
          requiredAttributes: record.requiredAttributes,
          status: record.status,
          path: `${config.http.path}/${record.slug}`,
        },
        null,
        2,
      )}\n`,
    );
  } finally {
    await pool.end();
  }
}

function parseArgs(argv: string[]): Options | null {
  if (argv.includes('--help') || argv.includes('-h')) return null;
  const values = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (!key?.startsWith('--')) throw new Error(`无法识别的参数：${key ?? ''}`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`${key} 需要一个值。`);
    const option = key.slice(2);
    if (values.has(option)) throw new Error(`${key} 重复指定。`);
    values.set(option, value);
    index += 1;
  }
  const slug = required(values, 'slug');
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) {
    throw new Error('--slug 只能包含小写字母、数字和连字符，长度 1-64。');
  }
  const name = required(values, 'name').trim();
  if (!name || name.length > 80) throw new Error('--name 长度必须为 1-80。');
  const audience = required(values, 'audience').trim();
  if (!audience || audience.length > 200) throw new Error('--audience 长度必须为 1-200。');
  const url = required(values, 'url').trim();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('--url 必须是合法的 http(s) URL。');
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('--url 必须是 http(s) URL，且不能包含用户名或密码。');
  }
  const description = (values.get('description') ?? '').trim();
  if (description.length > 2000) throw new Error('--description 最多 2000 个字符。');
  const scopes = (values.get('scopes') ?? '')
    .split(/[,\s]+/)
    .map((scope) => scope.trim())
    .filter(Boolean);
  if (scopes.length > 32) throw new Error('--scopes 最多 32 个。');
  for (const scope of scopes) {
    if (!/^[a-z][a-z0-9:_-]{0,63}$/i.test(scope)) {
      throw new Error(`scope 格式无效：${scope}`);
    }
  }
  const attributes = parseAttributes(values.get('attributes'));
  const status = values.get('status') ?? 'published';
  if (status !== 'published' && status !== 'disabled') {
    throw new Error('--status 只能是 published 或 disabled。');
  }
  return {
    slug,
    name,
    audience,
    url: parsed.href,
    description,
    scopes: [...new Set(scopes)],
    attributes,
    status,
  };
}

function parseAttributes(raw: string | undefined): Record<string, string[]> {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new Error('--attributes 必须是 JSON 对象。');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('--attributes 必须是 JSON 对象。');
  }
  const result: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!key || key.length > 64) throw new Error('属性名长度必须为 1-64。');
    const values = Array.isArray(value) ? value : [value];
    if (
      values.length === 0 ||
      values.some((item) => typeof item !== 'string' || !item || item.length > 200)
    ) {
      throw new Error(`属性 ${key} 的值必须是非空字符串或字符串数组。`);
    }
    // defineProperty keeps a literal `__proto__` key as data instead of
    // silently replacing the object prototype.
    Object.defineProperty(result, key, {
      value: values as string[],
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return result;
}

function required(values: Map<string, string>, key: string): string {
  const value = values.get(key);
  if (!value) throw new Error(`缺少 --${key}。`);
  return value;
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
