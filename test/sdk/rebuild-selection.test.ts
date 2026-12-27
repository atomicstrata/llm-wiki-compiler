/**
 * @file The names a host passes as `rebuildSources` are the ones it passed at
 * the call: changing its list afterwards changes nothing, on any SDK surface
 * that takes them.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initWiki, runCompilerOperation, type CompilerChatCall, type Wiki } from "../../src/index.js";
import { evidenceOf, hostModels, SOURCE_NAMES } from "./host-models.js";

const FIRST = `${SOURCE_NAMES[0]!.toLowerCase()}.md`;
const SECOND = `${SOURCE_NAMES[1]!.toLowerCase()}.md`;
let root: string;
let wiki: Wiki;

/** Start a compile of `rebuildSources`; the names of the sources it reads. */
async function read(rebuildSources?: string[]): Promise<string[]> {
  const requests: CompilerChatCall[] = [];
  const models = hostModels([]);
  const pending = runCompilerOperation({
    kind: "compile", root, ...(rebuildSources ? { rebuildSources } : {}),
    models: { ...models, complete: (request) => { requests.push(request); return models.complete(request); } },
  });
  if (rebuildSources) rebuildSources[0] = SECOND;
  await pending;
  const reads = requests.filter(({ purpose }) => purpose === "compile.extract-concepts");
  return SOURCE_NAMES.filter((name) => reads.some(({ system }) => system.split("--- SOURCE DOCUMENT ---").pop()!.includes(`${name} evidence`)));
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "llm-wiki-compiler-rebuild-selection-"));
  wiki = await initWiki({ root });
  for (const name of SOURCE_NAMES) await wiki.ingestText({ title: name, text: evidenceOf(name) });
  await read();
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe("a rebuild selection changed after the call", () => {
  it("does not redirect a runCompilerOperation compile", async () => {
    expect(await read([FIRST])).toEqual([SOURCE_NAMES[0]]);
  });

  it("does not redirect a dry run", async () => {
    const names = [FIRST];
    const pending = wiki.compileDryRun({ rebuildSources: names });
    names[0] = SECOND;
    expect((await pending).rebuildSources).toEqual([FIRST]);
  });

  it("does not turn a refusal of wiki.compile into a paid compile", async () => {
    const names = ["missing.md"];
    const pending = wiki.compile({ rebuildSources: names });
    names[0] = FIRST;
    await expect(pending).rejects.toThrow("missing.md");
  });

  it("still refuses what is no list of names", async () => {
    await expect(wiki.compileDryRun({ rebuildSources: [] })).rejects.toThrow("needs at least one source id");
  });
});
