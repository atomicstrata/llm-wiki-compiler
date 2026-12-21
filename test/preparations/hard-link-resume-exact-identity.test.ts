/**
 * @file test/preparations/hard-link-resume-exact-identity.test.ts
 * @description A resumed half-finished link-then-unlink commit may unlink a second name only when it provably names the
 * SAME regular file, decided from exact bigint identity. Number dev/ino cannot decide it on NTFS: 64-bit file ids above
 * 2^53 round, so two different adjacent files can report one Number identity and a Number compare would unlink the
 * foreign file (prune staging) or the live source (quarantine move).
 *
 * The false-equal Number identity is built on any host by stubbing `lstatLeaf` (the Number look) to report the SAME
 * Stats for two genuinely different files. Real hard links, including a source that already has a third link, still
 * resume: the link-count policy is not part of the proof.
 */
import { createHash } from "node:crypto";
import { link, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as presence from "../../src/utils/fs-presence.js";
import { classifyDeleteEnds } from "../../src/preparations/lifecycle-fs/prune-protocol.js";
import { moveObject } from "../../src/preparations/quarantine-move.js";
import { preparationQuarantineUnitPaths } from "../../src/preparations/paths.js";
import { namesOneRegularFile } from "../../src/utils/same-file.js";

const BODY = "planned object bytes";
let root = "";
beforeEach(async () => { root = await realpath(await mkdtemp(path.join(tmpdir(), "link-resume-"))); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const exists = (file: string): Promise<boolean> => lstat(file).then(() => true, () => false);

/** Report `file`'s real Stats for EVERY look, so any two files appear to share one Number identity. */
async function everyLookIsOneFile(file: string) {
  const forged = await lstat(file);
  return spyOn(presence, "lstatLeaf").mockImplementation((async () => ({ kind: "present", stats: forged })) as never);
}

describe("namesOneRegularFile", () => {
  it("is true for a hard link pair and for a pair where the source has a third link", async () => {
    const [a, b, c] = ["a", "b", "c"].map((name) => path.join(root, name)) as [string, string, string];
    await writeFile(a, BODY);
    await link(a, b);
    expect(await namesOneRegularFile(a, b)).toBe(true);
    await link(a, c);
    expect(await namesOneRegularFile(a, b)).toBe(true);
  });

  it("is false for distinct files, a symlink, a directory and an absent name", async () => {
    const [a, b, symbolic] = ["a", "b", "s"].map((name) => path.join(root, name)) as [string, string, string];
    await writeFile(a, BODY);
    await writeFile(b, BODY);
    await import("node:fs/promises").then((fs) => fs.symlink(a, symbolic));
    expect([await namesOneRegularFile(a, b), await namesOneRegularFile(a, symbolic), await namesOneRegularFile(a, root), await namesOneRegularFile(a, path.join(root, "gone"))])
      .toEqual([false, false, false, false]);
  });
});

describe("prune staging: both names present", () => {
  it("refuses two different files that share one Number identity, unlinking nothing", async () => {
    const [source, staging] = [path.join(root, "source"), path.join(root, "staging")];
    await writeFile(source, BODY);
    await writeFile(staging, "a foreign file in the staging slot");
    const look = await everyLookIsOneFile(source);
    try {
      await expect(classifyDeleteEnds(source, staging, "wiki/x.md")).rejects.toThrow(/present at both its source and staging slot/);
    } finally { look.mockRestore(); }
    expect([await exists(source), await readFile(staging, "utf8")]).toEqual([true, "a foreign file in the staging slot"]);
  });

  it("resumes a true link pair, unlinking only the staging name, even when the source has another link", async () => {
    const [source, staging, extra] = [path.join(root, "source"), path.join(root, "staging"), path.join(root, "extra")];
    await writeFile(source, BODY);
    await link(source, staging);
    await link(source, extra);
    expect(await classifyDeleteEnds(source, staging, "wiki/x.md")).toEqual({ sourcePresent: "present", stagingPresent: "absent" });
    expect([await exists(source), await exists(staging), await exists(extra)]).toEqual([true, false, true]);
  });
});

describe("quarantine move: source and destination both present", () => {
  const object = { logicalPath: "workspaces/ws/run.json", objectName: "obj-000000", byteCount: BODY.length, digest: createHash("sha256").update(BODY).digest("hex") };

  async function layout(): Promise<{ source: string; dest: string }> {
    const paths = preparationQuarantineUnitPaths(root, "qtn-unit");
    const source = path.join(root, ".llmwiki", object.logicalPath);
    const dest = paths.byteObjectFile(object.objectName);
    await mkdir(path.dirname(source), { recursive: true });
    await mkdir(path.dirname(dest), { recursive: true });
    return { source, dest };
  }

  it("refuses a different file at the destination that shares one Number identity, keeping the live source", async () => {
    const { source, dest } = await layout();
    await writeFile(source, "the live source, changed since the plan");
    await writeFile(dest, BODY);
    const look = await everyLookIsOneFile(source);
    try {
      await expect(moveObject(root, "qtn-unit", object)).rejects.toThrow(/source and destination both present/);
    } finally { look.mockRestore(); }
    expect([await readFile(source, "utf8"), await readFile(dest, "utf8")]).toEqual(["the live source, changed since the plan", BODY]);
  });

  it("completes a half-finished link commit: the source name goes, the destination bytes stay verified", async () => {
    const { source, dest } = await layout();
    await writeFile(source, BODY);
    await link(source, dest);
    await moveObject(root, "qtn-unit", object);
    expect([await exists(source), await readFile(dest, "utf8")]).toEqual([false, BODY]);
  });
});
