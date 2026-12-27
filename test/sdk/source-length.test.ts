/**
 * @file `maxSourceChars` on `ingest` and `ingestText`: one call may keep more
 * or less of a source than the environment allows, and nothing else changes.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initWiki, SDK_FEATURES, type Wiki } from "../../src/index.js";
import { fileExists } from "./host-models.js";

const TEXT = `${"A long line of a long document.\n".repeat(5_000)}THE END`;
const ENV = "LLMWIKI_MAX_SOURCE_CHARS";
let folder: string;
let root: string;
let wiki: Wiki;
let saved: string | undefined;

beforeEach(async () => {
  saved = process.env[ENV];
  delete process.env[ENV];
  folder = await mkdtemp(path.join(tmpdir(), "llm-wiki-compiler-source-length-"));
  root = path.join(folder, "project");
  wiki = await initWiki({ root });
  await writeFile(path.join(folder, "long.md"), TEXT);
});
afterEach(async () => {
  if (saved === undefined) delete process.env[ENV]; else process.env[ENV] = saved;
  await rm(folder, { recursive: true, force: true });
});

/** The two ways to add the same long text. */
const WAYS = [
  ["ingestText", (maxSourceChars?: number) => wiki.ingestText({ title: "Long", text: TEXT, maxSourceChars })],
  ["ingest", (maxSourceChars?: number) => wiki.ingest({ source: path.join(folder, "long.md"), maxSourceChars })],
] as const;

describe.each(WAYS)("maxSourceChars on %s", (_name, add) => {
  it("keeps a long document whole for that call only", async () => {
    const whole = await add(TEXT.length);
    expect(whole.truncated).toBe(false);
    expect(await readFile(path.join(root, "sources", whole.filename), "utf-8")).toContain("THE END");
    expect(await add()).toMatchObject({ truncated: true, charCount: 100_000 });
  });

  it("wins over the environment, in both directions", async () => {
    process.env[ENV] = "2000";
    expect(await add()).toMatchObject({ truncated: true, charCount: 2_000 });
    expect(await add(500)).toMatchObject({ truncated: true, charCount: 500 });
    expect((await add(TEXT.length)).truncated).toBe(false);
  });

  it.each([0, 49, 1.5, Number.NaN, "2000"])("is refused before anything is written when it is %p", async (value) => {
    await expect(add(value as number)).rejects.toThrow("maxSourceChars must be an integer of at least 50");
    expect(await fileExists(root, "sources/long.md")).toBe(false);
  });
});

it("is named for hosts that must know it is supported", () => {
  expect(SDK_FEATURES.maxSourceChars).toBe(true);
});
