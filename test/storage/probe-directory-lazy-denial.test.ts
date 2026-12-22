/**
 * @file test/storage/probe-directory-lazy-denial.test.ts
 * @description `probeDirectory(..., "list")` must prove a directory can really be READ, not merely opened. On
 * Windows `fs.access` performs no ACL check (Node v24 fs docs: "The `fs.access()` function, however, does not check the
 * ACL and therefore may report that a path is accessible even if the ACL restricts the user from reading or writing
 * to it"), and an `opendir` handle can be obtained and closed before any entry is requested, so a list denial that
 * only shows up on the first read would pass a probe built from access, opendir and close alone. The witness makes the
 * directory handle LAZY: opening and closing succeed, and reading rejects like a denied listing, through a
 * forwarding `node:fs/promises` mock that is armed only for the case. The probe must answer false, still bound,
 * with the handle closed, and must read at most one entry (no walk); a readable empty or non-empty directory
 * still answers true.
 */
import * as nodeFsPromises from "node:fs/promises";
import { mkdtemp, mkdir, rename, rm, writeFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Dir } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";

const realFsPromises = { ...nodeFsPromises };
const lazy = { armed: false, reads: 0, closes: 0, readError: null as Error | null, afterClose: null as (() => Promise<void>) | null };

vi.mock("node:fs/promises", () => {
  const opendir = async (...args: unknown[]): Promise<unknown> => {
    const real = await (realFsPromises.opendir as (...rest: unknown[]) => Promise<Dir>)(...args);
    if (!lazy.armed) return real;
    return {
      path: real.path,
      read: async () => { lazy.reads += 1; if (lazy.readError) throw lazy.readError; return real.read(); },
      close: async () => { lazy.closes += 1; await real.close(); await lazy.afterClose?.(); },
    };
  };
  return { ...realFsPromises, opendir, default: { ...realFsPromises, opendir } };
});

import { probeDirectory } from "../../src/storage/disk-guarded-leaves.js";
import { captureCandidateDirectoryBinding } from "../../src/storage/disk-record-directory.js";

let root = "";
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "probe-lazy-")));
  await mkdir(path.join(root, "archive"));
  Object.assign(lazy, { armed: false, reads: 0, closes: 0, readError: null, afterClose: null });
});
afterEach(async () => {
  lazy.armed = false;
  await rm(root, { recursive: true, force: true });
});

async function bound() {
  const binding = await captureCandidateDirectoryBinding(root, "archive");
  if (binding === null) throw new Error("fixture directory is not bindable");
  return binding;
}

describe("probeDirectory list over a lazily denied directory", () => {
  it("answers false when the first read is denied although opendir and close succeeded, and closes the handle", async () => {
    const binding = await bound();
    lazy.armed = true;
    lazy.readError = Object.assign(new Error("EPERM: operation not permitted, scandir"), { code: "EPERM" });
    expect(await probeDirectory(root, binding, "list")).toBe(false);
    expect([lazy.reads, lazy.closes]).toEqual([1, 1]);
  });

  it("answers true for a readable empty directory and for a populated one, reading at most one entry", async () => {
    const binding = await bound();
    lazy.armed = true;
    expect(await probeDirectory(root, binding, "list")).toBe(true);
    await writeFile(path.join(root, "archive", "a.json"), "{}");
    await writeFile(path.join(root, "archive", "b.json"), "{}");
    expect(await probeDirectory(root, binding, "list")).toBe(true);
    expect(lazy.reads).toBe(2); // one bounded read per probe, never a walk of the listing
    expect(lazy.closes).toBe(2);
  });

  it("answers false when the directory is replaced right after the probe's read and close (the FINAL rebind decides)", async () => {
    const binding = await bound();
    lazy.armed = true;
    // Runs immediately after the real close, before the probe's last re-check. The original is moved ASIDE (kept, so
    // its inode cannot be reused by the replacement) and a new directory takes its name.
    lazy.afterClose = async () => {
      await rename(path.join(root, "archive"), path.join(root, "archive-original"));
      await mkdir(path.join(root, "archive"));
    };
    expect(await probeDirectory(root, binding, "list")).toBe(false);
    expect([lazy.reads, lazy.closes]).toEqual([1, 1]);
  });
});
