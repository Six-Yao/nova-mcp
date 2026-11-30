import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { sha256Hex } from "../src/core/api.js";

const directory = path.join(process.cwd(), "db/migrations");

test("every migration has an immutable checksum snapshot", async () => {
  const snapshot = JSON.parse(
    await readFile(path.join(directory, "checksums.json"), "utf8"),
  ) as Record<string, string>;
  const files = (await readdir(directory)).filter((name) => name.endsWith(".sql")).sort();
  assert.deepEqual(files, Object.keys(snapshot).sort());
  for (const file of files) {
    const source = await readFile(path.join(directory, file), "utf8");
    assert.equal(sha256Hex(source), snapshot[file], `${file} changed without a new migration`);
  }
});

test("initial migration contains no destructive statements", async () => {
  const source = await readFile(path.join(directory, "001_initial.sql"), "utf8");
  assert.doesNotMatch(source, /\bDROP\s+(?:TABLE|COLUMN|SCHEMA)\b/i);
  assert.doesNotMatch(source, /\bTRUNCATE\b/i);
});
