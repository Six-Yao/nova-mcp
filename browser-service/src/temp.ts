import { chmod, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";

function assertSafeTempDir(directory: string): void {
  const resolved = path.resolve(directory);
  if (resolved === path.parse(resolved).root) {
    throw new Error("browser temp directory must not be a filesystem root");
  }
}

export async function prepareTempDir(directory: string): Promise<void> {
  assertSafeTempDir(directory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  process.env.TMPDIR = directory;
  process.env.TMP = directory;
  process.env.TEMP = directory;
  await cleanupTempDir(directory);
}

export async function cleanupTempDir(directory: string): Promise<void> {
  assertSafeTempDir(directory);
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    await Promise.all(
      entries.map((entry) =>
        rm(path.join(directory, entry.name), {
          recursive: true,
          force: true,
        }).catch(() => undefined),
      ),
    );
  } catch {
    // Stale temporary profiles are best-effort cleanup.
  }
}
