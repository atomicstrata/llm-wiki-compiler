/**
 * @file A bounded extraction must account for every old assignment before
 * retiring evidence. Exercise the same edited source and retry on both stores.
 */
import { expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { compileAndReport } from "../../src/compiler/index.js";
import { parseReExtraction } from "../../src/compiler/re-extraction.js";
import { parseFrontmatter } from "../../src/utils/markdown.js";
import { readState } from "../../src/utils/state.js";
import { DeterministicProvider, withProvider } from "../helpers/deterministic-provider.js";
import { makeTwin, useTwinFixture, writeSources, type Twin } from "./helpers.js";

let twin: Twin | undefined;
useTwinFixture(() => twin);
const source = "Topic A is 1. Topic B is 2.";
const a = { concept: "Topic A", summary: "One", is_new: true };
const b = { concept: "Topic B", summary: "Two", is_new: true };
const initial = { concepts: [a, b] };

it("rejects unusable replacements and unknown or repeated withdrawals", () => {
  for (const response of [
    { concepts: [{ ...a, concept: "!!!" }], withdrawn_slugs: ["topic-b"] },
    { concepts: [{ ...a, summary: " " }], withdrawn_slugs: ["topic-b"] },
    { concepts: [a], withdrawn_slugs: ["topic-b", "topic-b"] },
    { concepts: [a], withdrawn_slugs: ["topic-b", "unknown"] },
    { concepts: [a], withdrawn_slugs: "topic-b" },
  ]) {
    expect(parseReExtraction(JSON.stringify(response), ["topic-b"])).toBeUndefined();
  }
});

/** Check the old page itself, not just the exit status. */
async function orphaned(root: string) {
  const page = await readFile(path.join(root, "wiki/concepts/topic-b.md"), "utf8");
  return parseFrontmatter(page).meta.orphaned === true;
}

for (const mode of ["plain", "segmented"] as const) {
  for (const [name, response] of Object.entries({
    omission: { concepts: [a] },
    malformed: { concepts: [a, { ...b, summary: 5 }], withdrawn_slugs: ["topic-b"] },
    conflict: { ...initial, withdrawn_slugs: ["topic-b"] },
  })) {
    it(`${mode}: ${name} preserves ownership and retries on unchanged bytes`, async () => {
      twin = await makeTwin({ "sample.md": source });
      const root = twin[mode];
      const replies = [initial, response, initial];
      const provider = new DeterministicProvider({
        extract: () => JSON.stringify(replies.shift()), page: () => "Evidence.",
      });
      const run = () => withProvider(provider, () =>
        compileAndReport(root, { embeddings: false, ...(mode === "segmented" && { batchSize: 1 }) }));
      expect((await run()).errors).toEqual([]);
      await writeSources(root, { "sample.md": source + " Typo fixed." });
      expect((await run()).errors.length).toBeGreaterThan(0);
      expect(await orphaned(root)).toBe(false);
      expect((await readState(root)).sources["sample.md"]).toMatchObject({ hash: "", concepts: ["topic-a", "topic-b"] });
      expect((await run()).errors).toEqual([]);
      expect(provider.counts.toolCalls).toBe(3);
      expect(await orphaned(root)).toBe(false);
    }, 60_000);
  }
}
