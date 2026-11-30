import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { sha256Hex } from "../core/api.js";
import type { Logger } from "../core/api.js";

const MIGRATION_LOCK_ID = 872_411_001;

export function createPool(databaseUrl: string): Pool {
  return new Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: "nova-mcp",
  });
}

export function defaultMigrationsDirectory(): string {
  return fileURLToPath(new URL("../../db/migrations/", import.meta.url));
}

export async function runMigrations(
  pool: Pool,
  options: { directory?: string; logger?: Logger } = {},
): Promise<void> {
  const directory = options.directory ?? defaultMigrationsDirectory();
  const files = (await readdir(directory))
    .filter((name) => /^\d+_[A-Za-z0-9_-]+\.sql$/.test(name))
    .sort();
  if (files.length === 0) {
    throw new Error(`no migrations found in ${directory}`);
  }

  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_ID]);
    await client.query(`
      CREATE SCHEMA IF NOT EXISTS nova;
      CREATE TABLE IF NOT EXISTS nova.schema_migrations (
        version text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL
      );
    `);

    for (const file of files) {
      const source = await readFile(path.join(directory, file), "utf8");
      const checksum = sha256Hex(source);
      const existing = await client.query<{ checksum: string }>(
        "SELECT checksum FROM nova.schema_migrations WHERE version = $1",
        [file],
      );
      if (existing.rowCount && existing.rows[0]) {
        if (existing.rows[0].checksum !== checksum) {
          throw new Error(
            `migration ${file} checksum changed; applied migrations are append-only`,
          );
        }
        continue;
      }

      await client.query("BEGIN");
      try {
        await client.query(source);
        await client.query(
          "INSERT INTO nova.schema_migrations (version, checksum, applied_at) VALUES ($1, $2, now())",
          [file, checksum],
        );
        await client.query("COMMIT");
        options.logger?.info("migration applied", { version: file });
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_ID]);
    } finally {
      client.release();
    }
  }
}
