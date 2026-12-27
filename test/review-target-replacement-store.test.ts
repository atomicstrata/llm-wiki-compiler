/**
 * The store marks a replacement unresolved from the records alone, with no page read:
 * a replaced record that is marked, or that recorded a different target than its
 * replacement, leaves an edit unresolved, except for the retry of an interrupted approval.
 */
import { describe, it, expect } from "bun:test";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { replacementLeavesUnresolvedEdit } from "../src/compiler/candidate-unresolved-edit.js";
import { listCandidates, writeCandidate } from "../src/compiler/candidates.js";
import { sha256Text } from "../src/connectors/hash.js";
import type { ReviewCandidate } from "../src/utils/types.js";
import { useTempRoot } from "./fixtures/temp-root.js";
import { stageBatchCandidate, useQuietBatchTests } from "./fixtures/review-batch.js";

const H1 = sha256Text("page one");
const H2 = sha256Text("page two");
const BODY = "the proposal's own body";
const record = (over: Partial<ReviewCandidate>) => ({ body: BODY, ...over }) as ReviewCandidate;

describe("replacementLeavesUnresolvedEdit", () => {
  it.each([
    ["same target", { expectedTargetHash: H1 }, { expectedTargetHash: H1 }, false],
    ["different target", { expectedTargetHash: H1 }, { expectedTargetHash: H2 }, true],
    ["absent then present", { expectTargetAbsent: true }, { expectedTargetHash: H2 }, true],
    ["present then absent", { expectedTargetHash: H1 }, { expectTargetAbsent: true }, true],
    ["the page is exactly the replaced body (interrupted-approval retry)", { expectedTargetHash: H1 }, { expectedTargetHash: sha256Text(BODY) }, false],
    ["a legacy record with no target and no marker", {}, { expectedTargetHash: H2 }, false],
    ["a marked record, same target", { expectedTargetHash: H1, unresolvedEdit: true as const }, { expectedTargetHash: H1 }, true],
    ["a marked legacy record", { unresolvedEdit: true as const }, { expectedTargetHash: H2 }, true],
    ["a draft that records no target carries a marker", { unresolvedEdit: true as const }, {}, true],
    ["a draft that records no target and an unmarked record", { expectedTargetHash: H1 }, {}, false],
  ])("%s", (_label, replaced, draft, expected) => {
    expect(replacementLeavesUnresolvedEdit([record(replaced)], draft)).toBe(expected);
  });

  it("looks at every replaced record, not only the first", () => {
    const records = [record({ expectedTargetHash: H1 }), record({ expectedTargetHash: H1, unresolvedEdit: true })];
    expect(replacementLeavesUnresolvedEdit(records, { expectedTargetHash: H1 })).toBe(true);
  });
});

describe("writeCandidate", () => {
  const root = useTempRoot();
  useQuietBatchTests();

  it("keeps the marker of a duplicate that is not the canonical record, and leaves one record", async () => {
    const first = await stageBatchCandidate(root.dir, "beta", { expectedTargetHash: H1 });
    const dir = path.join(root.dir, ".llmwiki/candidates");
    const copy = { ...first, id: `${first.id}-copy`, unresolvedEdit: true };
    await writeFile(path.join(dir, `${copy.id}.json`), JSON.stringify(copy));
    await writeCandidate(root.dir, { ...first, expectedTargetHash: H1 } as never);
    const left = await listCandidates(root.dir);
    expect(left).toHaveLength(1);
    expect(left[0]?.unresolvedEdit).toBe(true);
    expect((await readdir(dir)).filter(f => f.endsWith(".json"))).toHaveLength(1);
    expect(JSON.parse(await readFile(path.join(dir, (await readdir(dir)).find(f => f.endsWith(".json"))!), "utf8")).unresolvedEdit).toBe(true);
  });

  it("does not mark a replacement over a record with the same target", async () => {
    const first = await stageBatchCandidate(root.dir, "beta", { expectedTargetHash: H1 });
    await writeCandidate(root.dir, { ...first, expectedTargetHash: H1 } as never);
    expect((await listCandidates(root.dir))[0]?.unresolvedEdit).toBeUndefined();
  });
});

describe("a marked record through the review commands", () => {
  const root = useTempRoot();
  useQuietBatchTests();

  it("is listed, shown and approved in a batch like any other proposal, and approving removes it", async () => {
    const [{ default: reviewListCommand }, { default: reviewShowCommand }, { approveBatch }] = await Promise.all([
      import("../src/commands/review-list.js"), import("../src/commands/review-show.js"), import("./fixtures/review-batch.js"),
    ]);
    const marked = await stageBatchCandidate(root.dir, "beta", { expectTargetAbsent: true, unresolvedEdit: true });
    const cwd = process.cwd();
    process.chdir(root.dir);
    try {
      await reviewListCommand();
      await reviewShowCommand(marked.id);
    } finally { process.chdir(cwd); }
    expect(process.exitCode ?? 0).toBe(0);
    expect((await listCandidates(root.dir))[0]?.unresolvedEdit).toBe(true);
    expect((await approveBatch(root.dir, marked.id)).results[0]?.status).toBe("approved");
    expect(await listCandidates(root.dir)).toEqual([]);
  });
});
