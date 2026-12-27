/**
 * @file test/keep-originals.test.ts
 * @description `ingest --keep-original`: the exact bytes of a local file are kept
 * under `originals/<source>/<sha256>.<ext>` and named in the saved source, an
 * earlier version stays after a re-ingest, and removing the source removes
 * every version it kept and nothing else.
 */

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { link, mkdir, readdir, readFile, realpath, rename, rm, stat, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { ingestSource } from "../src/commands/ingest.js";
import { rmCommandWith, type RmSteps } from "../src/commands/rm.js";
import { KEPT_RECORD } from "../src/sources/originals-record.js";
import { countOriginals, keepOriginal, originalFile, removeOriginals } from "../src/sources/originals.js";
import { applyRemovalLocked, planRemoval } from "../src/sources/removal.js";
import { deleteSource } from "../src/sources/store.js";
import { MAX_ORIGINAL_BYTES } from "../src/utils/constants.js";
import { parseFrontmatter } from "../src/utils/markdown.js";
import * as output from "../src/utils/output.js";
import { managedTempRoots } from "./fixtures/managed-temp-roots.js";

const roots = managedTempRoots();
afterEach(() => roots.cleanup());
const FIRST = "# Harbor survey\n\nThe north pier needs 14 new piles before the spring season.\n";
const SECOND = FIRST.replace("14", "17");
const nameOf = (text: string): string => `${createHash("sha256").update(text).digest("hex")}.md`;

/** A project with `survey.md` outside it, ingested once with the original kept. */
async function keptProject(): Promise<{ root: string; file: string; kept: string }> {
  const [root, outside] = [await roots.create("originals"), await roots.create("originals-in")];
  const file = path.join(outside, "survey.md");
  await writeFile(file, FIRST);
  await ingestSource(root, file, [], { keepOriginal: true });
  return { root, file, kept: path.join(root, "originals", "survey.md") };
}

/** The kept files without the record of which files ingest made. */
const copiesIn = async (folder: string): Promise<string[]> => (await readdir(folder)).filter((name) => name !== KEPT_RECORD).sort();

const recorded = async (root: string): Promise<unknown> =>
  parseFrontmatter(await readFile(path.join(root, "sources/survey.md"), "utf-8")).meta.original;

describe("ingest with the original kept", () => {
  it("keeps the exact bytes and names them in the saved source", async () => {
    const { root, kept } = await keptProject();
    expect(await copiesIn(kept)).toEqual([nameOf(FIRST)]);
    expect(await readFile(path.join(kept, nameOf(FIRST)), "utf-8")).toBe(FIRST);
    expect(await recorded(root)).toBe(nameOf(FIRST));
  });

  it.skipIf(process.platform === "win32")("keeps a private file private", async () => {
    const [root, outside] = [await roots.create("originals"), await roots.create("originals-in")];
    const file = path.join(outside, "survey.md");
    await writeFile(file, FIRST, { mode: 0o600 });
    const umask = process.umask(0o022);
    try {
      await ingestSource(root, file, [], { keepOriginal: true });
    } finally {
      process.umask(umask);
    }
    const folder = path.join(root, "originals/survey.md");
    for (const name of await readdir(folder)) expect((await stat(path.join(folder, name))).mode & 0o777).toBe(0o600);
  });

  it("refuses a file over the size limit", async () => {
    const [root, outside] = [await roots.create("originals"), await roots.create("originals-in")];
    const file = path.join(outside, "large.md");
    await writeFile(file, "");
    await truncate(file, MAX_ORIGINAL_BYTES + 1);
    await expect(ingestSource(root, file, [], { keepOriginal: true })).rejects.toThrow("100 MiB");
  });

  it.skipIf(process.platform === "win32")("refuses a named pipe instead of waiting on it", async () => {
    const [root, outside] = [await roots.create("originals"), await roots.create("originals-in")];
    execFileSync("mkfifo", [path.join(outside, "pipe.md")]);
    await expect(ingestSource(root, path.join(outside, "pipe.md"), [], { keepOriginal: true })).rejects.toThrow("regular file");
  });

  it("keeps nothing unless asked", async () => {
    const [root, outside] = [await roots.create("originals"), await roots.create("originals-in")];
    await writeFile(path.join(outside, "survey.md"), FIRST);
    await ingestSource(root, path.join(outside, "survey.md"));
    expect((await readdir(root)).includes("originals")).toBe(false);
    expect(await recorded(root)).toBeUndefined();
  });

  it("keeps the earlier version when the file changes, and points at the new one", async () => {
    const { root, file, kept } = await keptProject();
    await writeFile(file, SECOND);
    await ingestSource(root, file, [], { keepOriginal: true });
    expect(await copiesIn(kept)).toEqual([nameOf(FIRST), nameOf(SECOND)].sort());
    expect(await recorded(root)).toBe(nameOf(SECOND));
  });

  it("puts a missing copy back on an unchanged re-ingest", async () => {
    const { root, file, kept } = await keptProject();
    await rm(kept, { recursive: true });
    expect((await ingestSource(root, file, [], { keepOriginal: true })).writeStatus).toBe("unchanged");
    expect(await readFile(path.join(kept, nameOf(FIRST)), "utf-8")).toBe(FIRST);
  });

  it("refuses a kept copy whose bytes no longer match its name", async () => {
    const { root, file, kept } = await keptProject();
    await writeFile(path.join(kept, nameOf(FIRST)), "changed");
    await expect(ingestSource(root, file, [], { keepOriginal: true })).rejects.toThrow("does not match");
  });

  it("converts the bytes it keeps, even when the file changes meanwhile", async () => {
    const [root, outside] = [await roots.create("originals"), await roots.create("originals-in")];
    const file = path.join(outside, "survey.md");
    await writeFile(file, FIRST);
    // The "Ingesting" line is printed after the bytes are read and before they are converted.
    const status = spyOn(output, "status").mockImplementationOnce(() => writeFileSync(file, SECOND));
    try {
      await ingestSource(root, file, [], { keepOriginal: true });
    } finally {
      status.mockRestore();
    }
    expect(await recorded(root)).toBe(nameOf(FIRST));
    const saved = parseFrontmatter(await readFile(path.join(root, "sources/survey.md"), "utf-8"));
    expect([saved.body.trim(), saved.meta.source, saved.meta.title]).toEqual([FIRST.trim(), file, "survey"]);
  });

  it("leaves the source alone when the new copy cannot be kept", async () => {
    const { root, file, kept } = await keptProject();
    await writeFile(path.join(kept, nameOf(SECOND)), "something else");
    await writeFile(file, SECOND);
    await expect(ingestSource(root, file, [], { keepOriginal: true })).rejects.toThrow("does not match");
    expect(await recorded(root)).toBe(nameOf(FIRST));
  });

  it("refuses a web address before fetching it", async () => {
    const root = await roots.create("originals");
    await expect(ingestSource(root, "https://example.invalid/a.pdf", [], { keepOriginal: true })).rejects.toThrow("local file");
  });

  it("refuses an originals folder that links outside the project", async () => {
    const [root, outside] = [await roots.create("originals"), await roots.create("originals-in")];
    await writeFile(path.join(outside, "survey.md"), FIRST);
    const target = await roots.create("originals-out");
    await symlink(target, path.join(root, "originals"), "junction");
    await expect(ingestSource(root, path.join(outside, "survey.md"), [], { keepOriginal: true })).rejects.toThrow();
    expect(await readdir(target)).toEqual(["wiki"]);
  });
});

describe("removing a source with kept originals", () => {
  it("leaves files it did not make, even one named by its own digest", async () => {
    const { root, kept } = await keptProject();
    await writeFile(path.join(kept, nameOf(SECOND)), SECOND);
    const absent = path.join(root, "originals/absent.md");
    await mkdir(absent);
    await writeFile(path.join(absent, nameOf(SECOND)), SECOND);
    expect(await countOriginals(root, "survey.md")).toEqual({ copies: 1, others: 1 });
    expect([await deleteSource(root, "survey.md"), await deleteSource(root, "absent.md")]).toEqual([true, false]);
    expect([await readdir(kept), await readdir(absent)]).toEqual([[nameOf(SECOND)], [nameOf(SECOND)]]);
  });

  it("does not take over a matching file that was there before", async () => {
    const { root, file, kept } = await keptProject();
    await writeFile(path.join(kept, nameOf(SECOND)), SECOND);
    await writeFile(file, SECOND);
    await ingestSource(root, file, [], { keepOriginal: true });
    await deleteSource(root, "survey.md");
    expect(await readdir(kept)).toEqual([nameOf(SECOND)]);
  });

  it("refuses to remove anything when its record is damaged", async () => {
    const { root, kept } = await keptProject();
    await writeFile(path.join(kept, KEPT_RECORD), "{");
    await expect(deleteSource(root, "survey.md")).rejects.toThrow(KEPT_RECORD);
    expect(await copiesIn(kept)).toEqual([nameOf(FIRST)]);
    expect(await readdir(path.join(root, "sources"))).toEqual(["survey.md"]);
  });

  it("removes a copy that a backup tool has hard-linked elsewhere", async () => {
    const { root, kept } = await keptProject();
    const backup = path.join(await roots.create("originals-out"), "backup.md");
    await link(path.join(kept, nameOf(FIRST)), backup);
    expect(await deleteSource(root, "survey.md")).toBe(true);
    expect(await readdir(path.join(root, "originals"))).toEqual([]);
    expect(await readFile(backup, "utf-8")).toBe(FIRST);
  });

  it("leaves a copy that is edited after it was checked", async () => {
    const { root, kept } = await keptProject();
    const copy = path.join(kept, nameOf(FIRST));
    const time = new Date("2026-01-01T00:00:00Z");
    await utimes(copy, time, time);
    const edited = "x".repeat(FIRST.length);
    // Same size, with the old modification time put back.
    const edit = async (): Promise<void> => { await writeFile(copy, edited); await utimes(copy, time, time); };
    await expect(removeOriginals(await realpath(root), "survey.md", edit)).rejects.toThrow("changed");
    expect(await readFile(copy, "utf-8")).toBe(edited);
  });

  it("does not delete through a folder swapped for a link after the check", async () => {
    const { root, kept } = await keptProject();
    const outside = await roots.create("originals-out");
    await writeFile(path.join(outside, nameOf(FIRST)), FIRST);
    const project = await realpath(root);
    await expect(removeOriginals(project, "survey.md", async () => {
      await rename(kept, `${kept}.moved`);
      await symlink(outside, kept, "junction");
    })).rejects.toThrow("changed");
    expect(await readdir(outside)).toContain(nameOf(FIRST));
  });

  it("removes every version and leaves other files alone", async () => {
    const { root, file, kept } = await keptProject();
    await writeFile(file, SECOND);
    await ingestSource(root, file, [], { keepOriginal: true });
    await mkdir(path.join(root, "originals/other.md"));
    await writeFile(path.join(kept, "notes.txt"), "mine");
    expect(await deleteSource(root, "survey.md")).toBe(true);
    expect(await readdir(kept)).toEqual(["notes.txt"]);
    expect((await readdir(path.join(root, "originals"))).sort()).toEqual(["other.md", "survey.md"]);
  });

  it("removes the empty folder, and says so in the plan and the report", async () => {
    const { root } = await keptProject();
    const plan = (await planRemoval(root, "survey"))!;
    expect(plan.originals).toEqual({ copies: 1, others: 0 });
    const steps: RmSteps = {
      plan: async () => plan, acquireLock: async () => true, apply: (asked) => applyRemovalLocked(root, asked),
      regenerate: async () => {}, releaseLock: async () => {},
    };
    expect(await rmCommandWith(steps, "survey")).toBe(0);
    expect(await readdir(path.join(root, "originals"))).toEqual([]);
  });

  it("tells a nested source from a folder with the same name", async () => {
    const { root, kept } = await keptProject();
    const nested = originalFile(Buffer.from(SECOND), "x.md");
    await keepOriginal(await realpath(root), "survey.md/part.md", nested);
    await removeOriginals(root, "survey.md");
    expect(await readdir(kept)).toEqual(["part.md"]);
    expect(await countOriginals(root, "survey.md/part.md")).toEqual({ copies: 1, others: 0 });
  });

  it("keeps the source when its originals cannot be removed, so rm can be run again", async () => {
    const { root, kept } = await keptProject();
    const outside = await roots.create("originals-out");
    await writeFile(path.join(outside, nameOf(FIRST)), FIRST);
    await rm(kept, { recursive: true });
    await symlink(outside, kept, "junction");
    await expect(deleteSource(root, "survey.md")).rejects.toThrow("originals/survey.md");
    expect(await readdir(outside)).toContain(nameOf(FIRST));
    expect(await readdir(path.join(root, "sources"))).toEqual(["survey.md"]);
  });
});
