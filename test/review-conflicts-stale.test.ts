/**
 * A proposal whose target page moved on says so in `review show` and `review list`,
 * and a refused approval claims nothing is still live or resolved. Real compile and approval.
 */
import { beforeEach, describe, expect, it, vi } from "bun:test";
import { writeFile } from "node:fs/promises";
import reviewListCommand from "../src/commands/review-list.js";
import reviewShowCommand from "../src/commands/review-show.js";
import { writeCandidate } from "../src/compiler/candidates.js";
import { useCompileProject } from "./fixtures/compile-project.js";
import { stageDisputingAlphaAndBetaUpdate } from "./fixtures/disputing-proposals.js";
import { useQuietBatchTests } from "./fixtures/review-batch.js";
import { approveVia, conceptPage } from "./fixtures/review-target-approve.js";

const ctx = useCompileProject({ dirSuffix: "conflicts-stale", sourceContent: "# Sample\n\nAlpha and Beta are related." });
useQuietBatchTests();
beforeEach(() => { process.exitCode = 0; });

const STALE = "approval will refuse it and keep the page";
const UNRESOLVED = "compare the two before approving";

/** Run a command from the project root and return everything it printed. */
async function printed(run: () => Promise<void>): Promise<string> {
  const log = vi.spyOn(console, "log");
  log.mockClear();
  const previous = process.cwd();
  process.chdir(ctx.dir);
  try { await run(); } finally { process.chdir(previous); }
  return log.mock.calls.flat().join("\n");
}

describe("a proposal whose target page moved on", () => {
  it("is called stale in show and list, and its refused approval claims nothing is live", async () => {
    const ids = await stageDisputingAlphaAndBetaUpdate(ctx.dir);
    await writeFile(conceptPage(ctx.dir, "alpha"), "---\ntitle: Alpha\n---\nA page a person wrote.\n");
    expect(await printed(() => reviewShowCommand(ids.alpha!))).toContain(STALE);
    expect(await printed(reviewListCommand)).toContain(STALE);
    const approval = await printed(async () => { expect(await approveVia(ctx.dir, "single", ids.alpha!)).toBe(false); });
    expect(approval).toContain("Candidate not approved");
    expect(approval).not.toContain("Still live and disputed");
    expect(approval).not.toContain("Approved");
  });

  it("is told to compare when an earlier edit is unresolved, and a current proposal says nothing", async () => {
    const ids = await stageDisputingAlphaAndBetaUpdate(ctx.dir);
    const flagged = await writeCandidate(ctx.dir, { title: "Gamma", slug: "gamma", summary: "", sources: [], unresolvedEdit: true,
      body: "---\ntitle: Gamma\n---\n\nBody for gamma.\n" });
    expect(await printed(() => reviewShowCommand(flagged.id))).toContain(UNRESOLVED);
    const quiet = await printed(() => reviewShowCommand(ids.beta!));
    expect(quiet).not.toContain(STALE);
    expect(quiet).not.toContain(UNRESOLVED);
  });
});
