/**
 * A page that would be written live is held for review instead when a pending proposal
 * for the same slug is stale (its recorded page changed), however the compile came to
 * regenerate it: changed source bytes, changed prompt modifiers or another source.
 */
import { describe, it, expect, vi, beforeEach } from "bun:test";
import { writeFile } from "node:fs/promises";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { compileAndReport } from "../src/compiler/index.js";
import { listCandidates, readCandidate } from "../src/compiler/candidates.js";
import { diskCompileAccess } from "../src/compiler/compile-access.js";
import { batchAccess } from "../src/compiler/batch/access.js";
import { sha256Text } from "../src/connectors/hash.js";
import { stubEnv } from "./stubs.js";
import { useCompileProject } from "./fixtures/compile-project.js";
import { useQuietBatchTests } from "./fixtures/review-batch.js";
import reviewRejectCommand from "../src/commands/review-reject.js";
import { approveVia, conceptPage, holdLowConfidence, stubProvider } from "./fixtures/review-target-approve.js";

const ctx = useCompileProject({ dirSuffix: "review-target-stale-hold", sourceContent: "# Sample\n\nAlpha is described here." });
useQuietBatchTests();
beforeEach(() => { process.exitCode = 0; });

const OLD = "---\ntitle: Alpha\n---\nOriginal text.\n";
const EDITED = "---\ntitle: Alpha\n---\nAn edit made after the proposal.\n";
const page = () => conceptPage(ctx.dir, "alpha");

/** A policy-held proposal for alpha, then a person's edit of the live page. */
async function staleProposal(): Promise<string> {
  await writeFile(page(), OLD);
  await holdLowConfidence(ctx.dir);
  stubProvider([{ concept: "Alpha", confidence: 0.2 }]);
  const id = (await compileAndReport(ctx.dir, {})).candidates![0]!;
  await writeFile(page(), EDITED);
  vi.restoreAllMocks();
  stubProvider([{ concept: "Alpha", confidence: 0.9 }]); // what policy would publish
  return id;
}

/** The edit survived, and the proposal was replaced in place by one recording the edited page. */
async function expectHeldAgainstEdit(id: string): Promise<void> {
  expect(await readFile(page(), "utf8")).toBe(EDITED);
  expect((await listCandidates(ctx.dir)).map(c => c.id)).toEqual([id]);
  expect((await readCandidate(ctx.dir, id))?.expectedTargetHash).toBe(sha256Text(EDITED));
  expect(await approveVia(ctx.dir, "single", id)).toBe(true);
}

const SOURCE = () => path.join(ctx.dir, "sources", "sample.md");
const changeSource = (text: string) => writeFile(SOURCE(), `# Sample\n\n${text}`);
const FORCED_BODY = "Body written by the forced review compile, long enough to be valid.";
const PLAIN = {};
const FORCED = { review: true };

/** The edited page is untouched and the one pending proposal still records it (and still holds it). */
async function expectStillHeld(id: string): Promise<void> {
  expect(await readFile(page(), "utf8")).toBe(EDITED);
  const pending = await listCandidates(ctx.dir);
  expect(pending.map(c => c.id)).toEqual([id]);
  expect(pending[0]?.expectedTargetHash).toBe(sha256Text(EDITED));
  expect(pending[0]?.unresolvedEdit).toBe(true);
}

async function reject(id: string): Promise<void> {
  const cwd = process.cwd();
  process.chdir(ctx.dir);
  try { await reviewRejectCommand(id); } finally { process.chdir(cwd); }
}

/** Back on a confident extraction, another source change and a plain compile still leave the edit held. */
async function secondPlainRegenerationStaysHeld(id: string): Promise<void> {
  vi.restoreAllMocks();
  stubProvider([{ concept: "Alpha", confidence: 0.9 }]);
  await changeSource("Second change.");
  await compileAndReport(ctx.dir, PLAIN);
  await expectStillHeld(id);
}

describe("the hold lasts until the person approves or rejects", () => {
  it("survives two consecutive plain regenerations", async () => {
    const id = await staleProposal();
    await changeSource("First change.");
    await compileAndReport(ctx.dir, PLAIN);
    await expectStillHeld(id);
    await changeSource("Second change.");
    await compileAndReport(ctx.dir, PLAIN);
    await expectStillHeld(id);
  });

  it("survives an explicit compile --review in between", async () => {
    const id = await staleProposal();
    await changeSource("First change.");
    await compileAndReport(ctx.dir, PLAIN);
    // The source must change again, or the forced run may skip it; the body is new so the record shows who wrote it.
    vi.restoreAllMocks();
    stubProvider([{ concept: "Alpha", confidence: 0.9 }], FORCED_BODY);
    await changeSource("Forced review change.");
    await compileAndReport(ctx.dir, FORCED);
    await expectStillHeld(id);
    const forced = await readCandidate(ctx.dir, id);
    expect(forced?.reviewMode).toBe("forced");
    expect(forced?.body).toContain(FORCED_BODY);
    await secondPlainRegenerationStaysHeld(id);
  });

  it("survives a policy hold in between", async () => {
    const id = await staleProposal();
    await changeSource("First change.");
    await compileAndReport(ctx.dir, PLAIN);
    vi.restoreAllMocks();
    stubProvider([{ concept: "Alpha", confidence: 0.2 }]); // trips the low-confidence hold
    await changeSource("Held by policy.");
    await compileAndReport(ctx.dir, PLAIN);
    await expectStillHeld(id);
    // A real policy hold names the low-confidence rule, which the unresolved-edit hold alone would not.
    const held = await readCandidate(ctx.dir, id);
    expect(held?.reviewMode).toBe("policy");
    expect(held?.heldReasons?.map(r => r.code)).toContain("low-confidence");
    await secondPlainRegenerationStaysHeld(id);
  });

  it.each(["approve", "reject"] as const)("ends with %s: the next plain compile publishes as today", async resolution => {
    const id = await staleProposal();
    await changeSource("First change.");
    await compileAndReport(ctx.dir, PLAIN);
    if (resolution === "approve") expect(await approveVia(ctx.dir, "single", id)).toBe(true);
    else await reject(id);
    await changeSource("Second change.");
    await compileAndReport(ctx.dir, PLAIN);
    expect(await listCandidates(ctx.dir)).toEqual([]);
    expect(await readFile(page(), "utf8")).toContain("Generated page body");
  });

  it("does not mark a proposal the person's edit did not make stale", async () => {
    await writeFile(page(), OLD);
    await holdLowConfidence(ctx.dir);
    stubProvider([{ concept: "Alpha", confidence: 0.2 }]);
    await compileAndReport(ctx.dir, PLAIN);
    await changeSource("Changed.");
    await compileAndReport(ctx.dir, PLAIN);
    expect((await listCandidates(ctx.dir))[0]?.unresolvedEdit).toBeUndefined();
  });
});

describe("a plain compile with a stale pending proposal", () => {
  it("holds the page when the source bytes also changed", async () => {
    const id = await staleProposal();
    await writeFile(path.join(ctx.dir, "sources", "sample.md"), "# Sample\n\nAlpha, described differently.");
    await compileAndReport(ctx.dir, {});
    await expectHeldAgainstEdit(id);
  });

  it("holds the page when the prompt modifiers changed", async () => {
    const id = await staleProposal();
    stubEnv("LLMWIKI_OUTPUT_LANG", "Japanese");
    await compileAndReport(ctx.dir, {});
    await expectHeldAgainstEdit(id);
  });

  it("holds the page when a second source produces the same slug", async () => {
    const id = await staleProposal();
    await writeFile(path.join(ctx.dir, "sources", "other.md"), "# Other\n\nAlpha again.");
    await compileAndReport(ctx.dir, {});
    await expectHeldAgainstEdit(id);
  });

  it("still publishes a page with no pending proposal, or a current one", async () => {
    await writeFile(page(), OLD);
    stubProvider([{ concept: "Alpha", confidence: 0.9 }]);
    await compileAndReport(ctx.dir, {});
    expect(await readFile(page(), "utf8")).toContain("Generated page body");
    expect(await listCandidates(ctx.dir)).toEqual([]);
  });

  it("the batch compile's access shares the check", () => {
    expect(typeof batchAccess({ root: ctx.dir } as Parameters<typeof batchAccess>[0]).hasUnresolvedEdit).toBe("function");
    expect(typeof diskCompileAccess(ctx.dir).hasUnresolvedEdit).toBe("function");
  });
});
