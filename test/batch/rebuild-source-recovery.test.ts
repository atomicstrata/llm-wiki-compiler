/**
 * @file test/batch/rebuild-source-recovery.test.ts
 * @description Recovery of a forced batch rebuild (twin projects, mocked
 * provider, no network). Interruptions are CONTROLLED EXCEPTIONS (a
 * non-retryable provider error, then an injected checkpoint failure), not
 * power loss or SIGKILL. Alpha has a committed, matching extraction snapshot;
 * `--rebuild-source alpha.md` now answers with one different concept,
 * withdrawing its old ownership:
 * - a failure DURING the forced extraction stops the run; the resumed attempt
 *   extracts Alpha again (never reusing the old snapshot's concepts);
 * - a second interruption after page generation and the orphan pass (before
 *   seeds and the state commit) resumes under the same canonical request;
 * - the result is the incumbent's: Alpha's sole page orphaned with its body
 *   kept, the shared page rebuilt from Gamma alone, Alpha recorded as owning
 *   only its new concept.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { parseFrontmatter } from "../../src/utils/markdown.js";
import { readState } from "../../src/utils/state.js";
import { compileTwins, compileUnderTestProvider, EMBEDDINGS_OFF, failAdvanceInto, makeTwin, snapshotOf, sourceNaming, stubDeterministicProvider, TWIN_CASE_TIMEOUT_MS, useTwinFixture, type Twin } from "./helpers.js";

const SOURCES = {
  "alpha.md": sourceNaming("Alpha", "Shared Idea", "Alpha Only"),
  "gamma.md": sourceNaming("Gamma", "Shared Idea"),
};

let twin: Twin;

useTwinFixture(() => twin);

/** One concept page's frontmatter and body. */
const pageOf = async (root: string, slug: string): Promise<ReturnType<typeof parseFrontmatter>> =>
  parseFrontmatter(await readFile(path.join(root, "wiki", "concepts", `${slug}.md`), "utf-8"));

/** The answer that withdraws Alpha's old ownership and names one new concept. */
const ALPHA_REPLACED = JSON.stringify({
  withdrawn_slugs: ["shared-idea", "alpha-only"],
  concepts: [{ concept: "Alpha Replacement", summary: "Alpha Replacement summary.", is_new: true, tags: ["alpha"] }],
});

/** The deterministic double, except that Alpha now answers `ALPHA_REPLACED`, failing first while `failing.on`. */
function stubAlphaReplaced(failing: { on: boolean }): { alpha: number } {
  const counts = { alpha: 0 };
  stubDeterministicProvider(() => true, (system) => {
    if (!system.includes("# Alpha")) return undefined;
    counts.alpha += 1;
    if (failing.on) throw Object.assign(new Error("injected provider failure during forced extraction"), { nonRetryable: true });
    return ALPHA_REPLACED;
  });
  return counts;
}

/** Interrupt the segmented twin's forced run during Alpha's extraction, then again before seeds. */
async function twiceInterrupted(failing: { on: boolean }): Promise<void> {
  const request = { batchSize: 1, rebuildSources: ["alpha.md"], ...EMBEDDINGS_OFF };
  await expect(compileUnderTestProvider(twin.segmented, request)).rejects.toThrow("injected provider failure");
  failing.on = false;
  failAdvanceInto("seeds");
  await expect(compileUnderTestProvider(twin.segmented, request)).rejects.toThrow("injected failure before seeds");
}

describe("an interrupted forced rebuild (batch)", () => {
  it("never reuses the old snapshot and resumes to the incumbent's withdrawn-ownership result", async () => {
    twin = await makeTwin(SOURCES);
    await compileTwins(twin, 2);
    expect((await readState(twin.segmented)).sources["alpha.md"]!.extraction).toBeDefined();
    const before = await pageOf(twin.segmented, "alpha-only");
    const failing = { on: false };
    const counts = stubAlphaReplaced(failing);
    await compileUnderTestProvider(twin.plain, { rebuildSources: ["alpha.md"], ...EMBEDDINGS_OFF });
    failing.on = true;
    counts.alpha = 0;
    await twiceInterrupted(failing);
    const resumed = await compileUnderTestProvider(twin.segmented, { rebuildSources: ["./alpha.md"], ...EMBEDDINGS_OFF });
    expect(resumed).toMatchObject({ mode: "batch", batch: { phase: "done" } });
    expect(counts.alpha).toBe(2);
    expect(await snapshotOf(twin.segmented)).toEqual(await snapshotOf(twin.plain));
    const state = await readState(twin.segmented);
    expect(state.sources["alpha.md"]).toMatchObject({ concepts: ["alpha-replacement"] });
    expect(await pageOf(twin.segmented, "alpha-only")).toMatchObject({ meta: { orphaned: true }, body: before.body });
    expect((await pageOf(twin.segmented, "shared-idea")).meta.sources).toEqual(["gamma.md"]);
  }, TWIN_CASE_TIMEOUT_MS);
});
