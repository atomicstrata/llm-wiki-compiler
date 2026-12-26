/**
 * @file test/docling-reader.test.ts
 * @description `ingest --pdf-reader docling` through the real ingest, with a small
 * stand-in for the `docling` program on PATH that records how it was called.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ingestSource } from "../src/commands/ingest.js";
import * as processTree from "../src/utils/process-tree.js";
import { exec, CLI, CLI_RUNTIME_FLAGS } from "./fixtures/run-cli.js";
import { doclingDocument } from "./fixtures/docling-document.js";
import { managedTempRoots } from "./fixtures/managed-temp-roots.js";
import { pagedPdf } from "./fixtures/paged-pdf.js";

const roots = managedTempRoots();
const searchPath = process.env.PATH;
const PDF = pagedPdf(["one", "two", "three"]);
let root: string, bin: string, pdf: string;

beforeEach(async () => {
  root = await roots.create("docling-reader");
  bin = await roots.create("docling-reader-bin");
  pdf = path.join(await roots.create("docling-reader-in"), "-report.pdf");
  await writeFile(pdf, PDF);
});
afterEach(async () => { process.env.PATH = searchPath; await roots.cleanup(); });

/** Put a `docling` on PATH that saves its arguments and input, then runs `ending`. */
async function standIn(ending: string): Promise<void> {
  await writeFile(path.join(bin, "result.json"), JSON.stringify(doclingDocument()));
  const script = `#!/bin/sh\nprintf '%s\\n' "$@" > '${bin}/args'\ncp "$1" '${bin}/input'\npwd > '${bin}/folder'\nwhile [ "$1" != --output-file ]; do shift; done\n${ending}\n`;
  await writeFile(path.join(bin, "docling"), script, { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${searchPath}`;
}

const ingest = (file = pdf, keepOriginal = false) => ingestSource(root, file, [], { pdfReader: "docling", keepOriginal });

describe.skipIf(process.platform === "win32")("ingest --pdf-reader docling", () => {
  it("saves the table with page marks and records the reader", async () => {
    await standIn(`cp '${bin}/result.json' "$2"`);
    const { filename } = await ingest();
    const saved = await readFile(path.join(root, "sources", filename), "utf8");
    expect(saved).toContain("\nsourceType: pdf\npdfReader: docling\n");
    expect(saved).toContain("| Piles \\| steel | 120 | 95 |");
    expect(saved).toContain("-- 3 of 3 --");
  });

  it("gives Docling a private copy, keeps it off the network services, and removes the copy", async () => {
    await standIn(`cp '${bin}/result.json' "$2"`);
    await ingest(pdf, true);
    expect((await readFile(path.join(bin, "input"))).equals(PDF)).toBe(true);
    const args = (await readFile(path.join(bin, "args"), "utf8")).trim().split("\n");
    expect(args).toEqual(["input.pdf", "--from", "pdf", "--to", "json", "--no-ocr", "--image-export-mode", "placeholder", "--no-enable-remote-services", "--fail-on", "partial", "--quiet", "--output-file", "output.json"]);
    await expect(readdir((await readFile(path.join(bin, "folder"), "utf8")).trim())).rejects.toThrow("ENOENT");
  });

  it("shows Docling's own message when it fails, and saves nothing", async () => {
    await standIn("echo 'input.pdf is not valid' >&2; exit 1");
    await expect(ingest()).rejects.toThrow("Docling could not read this PDF (exit code 1): input.pdf is not valid");
    await expect(readdir(path.join(root, "sources"))).rejects.toThrow("ENOENT");
  });

  it("refuses a result with fewer pages than the PDF", async () => {
    const short = { ...doclingDocument(), pages: { "1": {}, "2": {} }, tables: [], body: { label: "", children: [{ $ref: "#/texts/1" }] } };
    await standIn(`cp '${bin}/result.json' "$2"`);
    await writeFile(path.join(bin, "result.json"), JSON.stringify(short));
    await expect(ingest()).rejects.toThrow("Docling read 2 of the 3 pages of this PDF");
  });

  it("finds Docling through a relative PATH entry", async () => {
    await standIn(`cp '${bin}/result.json' "$2"`);
    process.env.PATH = `${path.relative(process.cwd(), bin)}${path.delimiter}${searchPath}`;
    expect((await ingest()).sourceType).toBe("pdf");
  });

  it("is reached by the command-line flag", async () => {
    await standIn(`cp '${bin}/result.json' "$2"`);
    await exec(process.execPath, [...CLI_RUNTIME_FLAGS, CLI, "ingest", pdf, "--pdf-reader", "docling"], { cwd: root });
    const [saved] = await readdir(path.join(root, "sources"));
    expect(await readFile(path.join(root, "sources", saved!), "utf8")).toContain("| Item | 2025 | 2026 |");
  });

  it("leaves no copy of the PDF behind when it is interrupted", async () => {
    const temporary = await roots.create("docling-reader-tmp");
    await standIn(`echo copy > "$TMPDIR/own-copy.pdf"; kill -INT "$PPID"; exec tail -f /dev/null`);
    const run = exec(process.execPath, [...CLI_RUNTIME_FLAGS, CLI, "ingest", pdf, "--pdf-reader", "docling", "--keep-original"], { cwd: root, env: { ...process.env, TMPDIR: temporary } });
    await expect(run).rejects.toMatchObject({ signal: "SIGINT" });
    expect(await readFile(path.join(bin, "folder"), "utf8")).toContain("docling-reader-tmp");
    expect((await readdir(temporary)).filter((name) => name.startsWith("llmwiki-"))).toEqual([]);
  });

  it("waits for a slow Docling to stop, stops what it started, and only then removes the copy", async () => {
    const temporary = await roots.create("docling-reader-tmp");
    // The helper ignores the request to stop and keeps making its folder again; Docling itself writes once more before it ends.
    // Both would end with the test's own folder, so a failure here leaves nothing running.
    const helper = `(trap '' TERM; exec 2>/dev/null; while [ -d '${bin}' ]; do mkdir -p "$TMPDIR/helper"; done) & echo $! > '${bin}/helper'`;
    const slow = `trap 'sleep 0.3; echo late > "$TMPDIR/late.pdf" && echo wrote > "${bin}/late"; exit 0' TERM`;
    await standIn(`${helper}\n${slow}\nkill -INT "$PPID"\nwhile [ -d '${bin}' ]; do sleep 0.05; done`);
    const run = exec(process.execPath, [...CLI_RUNTIME_FLAGS, CLI, "ingest", pdf, "--pdf-reader", "docling"], { cwd: root, env: { ...process.env, TMPDIR: temporary } });
    await expect(run).rejects.toMatchObject({ signal: "SIGINT" });
    expect(await readFile(path.join(bin, "late"), "utf8")).toBe("wrote\n");
    const helperId = Number(await readFile(path.join(bin, "helper"), "utf8"));
    expect(() => process.kill(helperId, 0)).toThrow("ESRCH");
    expect((await readdir(temporary)).filter((name) => name.startsWith("llmwiki-"))).toEqual([]);
  });

  it("stops what a failed Docling left running before it removes the copy", async () => {
    await standIn(`(exec 2>/dev/null; while [ -d '${bin}' ]; do mkdir -p "$TMPDIR/helper"; done) & echo $! > '${bin}/helper'\nexit 1`);
    await expect(ingest()).rejects.toThrow("exit code 1");
    const helperId = Number(await readFile(path.join(bin, "helper"), "utf8"));
    expect(() => process.kill(helperId, 0)).toThrow("ESRCH");
    await expect(readdir((await readFile(path.join(bin, "folder"), "utf8")).trim())).rejects.toThrow("ENOENT");
  });

  it.each([
    ["does not use a result that something Docling started may still change", 0, "may still be running, so its result was not used"],
    ["still gives Docling's own failure when its end is not certain", 1, "exit code 1"],
  ])("%s", async (_name, exitCode, message) => {
    await standIn(`cp '${bin}/result.json' "$2"\nexit ${exitCode}`);
    const unsure = spyOn(processTree, "stoppable").mockReturnValue({ stop: async () => false, kill: () => false });
    try { await expect(ingest()).rejects.toThrow(message); } finally { unsure.mockRestore(); }
    await expect(readdir(path.join(root, "sources"))).rejects.toThrow("ENOENT");
    const folder = (await readFile(path.join(bin, "folder"), "utf8")).trim();
    expect(await readdir(folder)).toContain("input.pdf");
    await rm(folder, { recursive: true });
  });

  it("refuses a result too large to read", async () => {
    await standIn(`dd if=/dev/zero of="$2" bs=1 count=0 seek=209715201 2>/dev/null`);
    await expect(ingest()).rejects.toThrow("Docling's output is over 200 MiB");
  });

  it("refuses when Docling reports success but writes nothing", async () => {
    await standIn("exit 0");
    await expect(ingest()).rejects.toThrow("Docling's output could not be read");
  });
});

describe("--pdf-reader docling refusals", () => {
  it("says how to install Docling when it is missing", async () => {
    process.env.PATH = bin;
    await expect(ingest()).rejects.toThrow("Docling is not installed, or is not on your PATH");
  });

  it("works only with a local PDF", async () => {
    const note = path.join(root, "note.md");
    await mkdir(root, { recursive: true });
    await writeFile(note, "A note.");
    for (const source of [note, "https://example.com/report.pdf"]) {
      await expect(ingest(source)).rejects.toThrow("--pdf-reader works only with a local PDF file");
    }
  });
});
