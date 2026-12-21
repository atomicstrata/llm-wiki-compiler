/**
 * @file test/scale-measure/disk-bytes-errors.test.ts
 * @description Disk measurements count absent areas as zero but refuse paths
 * that exist and cannot be enumerated, so a broken measurement is visible.
 */

import * as fsp from "node:fs/promises";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, spyOn } from "bun:test";
import { diskBytes } from "./environment.js";

it("counts a genuinely absent corpus area as zero", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "llmwiki-disk-bytes-"));
  try {
    expect((await diskBytes(root)).sources).toEqual({ files: 0, bytes: 0 });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("refuses a corpus area that exists but is not a directory", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "llmwiki-disk-bytes-"));
  try {
    await writeFile(path.join(root, "sources"), "unreadable as a directory");
    await expect(diskBytes(root)).rejects.toMatchObject({ code: "ENOTDIR" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("refuses an indexed store parent that exists but is not a directory", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "llmwiki-disk-bytes-"));
  try {
    await mkdir(path.join(root, ".llmwiki"));
    await writeFile(path.join(root, ".llmwiki", "indexed"), "not a store directory");
    await expect(diskBytes(root)).rejects.toMatchObject({ code: "ENOTDIR" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("refuses an incumbent file whose parent cannot be traversed", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "llmwiki-disk-bytes-"));
  try {
    await mkdir(path.join(root, "wiki"));
    await writeFile(path.join(root, "wiki", "graph"), "not a directory");
    await expect(diskBytes(root)).rejects.toMatchObject({ code: "ENOTDIR" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("still refuses a regular-file ancestor when the host reports it as ENOENT (Windows), and still counts a missing ancestor as absent", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "llmwiki-disk-bytes-"));
  const real = fsp.lstat;
  // Windows answers ENOENT, not ENOTDIR, for a path under a regular file (libuv has no ENOTDIR mapping).
  const windowsLike = spyOn(fsp, "lstat").mockImplementation((async (target: string, options?: object) => {
    if (String(target).includes(`graph${path.sep}`)) throw Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" });
    return real(target as never, options as never);
  }) as never);
  try {
    await mkdir(path.join(root, "wiki"));
    await expect(diskBytes(root)).resolves.toMatchObject({ "wiki/graph/events.jsonl": 0 }); // wiki/graph missing: genuinely absent
    await writeFile(path.join(root, "wiki", "graph"), "a file where the directory belongs");
    await expect(diskBytes(root)).rejects.toMatchObject({ code: "ENOTDIR" });
  } finally {
    windowsLike.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});
