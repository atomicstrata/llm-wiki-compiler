/**
 * A refused approval names the recovery that fits the kind of proposal, and keeps the page and candidate.
 */
import { it, expect, vi, beforeEach } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import reviewApproveCommand from "../src/commands/review-approve.js";
import { listCandidates, type CandidateDraft } from "../src/compiler/candidates.js";
import { sha256Text } from "../src/connectors/hash.js";
import { useTempRoot } from "./fixtures/temp-root.js";
import { stageBatchCandidate, useQuietBatchTests } from "./fixtures/review-batch.js";

const root = useTempRoot();
useQuietBatchTests();
beforeEach(() => { process.exitCode = 0; });

const OLD = "---\ntitle: Target\n---\nOriginal.\n";
const EDITED = "---\ntitle: Target\n---\nEdited since.\n";
const PROVENANCE = { connectorId: "c", connectorVersion: "1", sourceUrl: "https://example.test/a", fetchedAt: "2026-01-01T00:00:00.000Z", contentHash: sha256Text("c"), draftContentHash: sha256Text("d"), idempotencyKey: sha256Text("k") };

const KINDS: [string, Partial<CandidateDraft>, RegExp][] = [
  ["compile", { sourceStates: {}, expectedTargetHash: sha256Text(OLD) }, /compile --review/],
  ["connector", { connectorProvenance: PROVENANCE, expectedTargetHash: sha256Text(OLD) }, /Fetch it again/],
  ["import", { reviewMode: "imported", expectedTargetHash: sha256Text(OLD) }, /merge the imported text/],
  ["sdk staging", { expectTargetAbsent: true }, /stage the page again/],
  ["lint fix", { expectedTargetHash: sha256Text(OLD) }, /lint --fix-propose/],
  ["an unrecognized kind", { expectedTargetHash: sha256Text(OLD), targetEntityType: undefined }, /Propose it again/],
];

it.each(KINDS)("a stale %s proposal gets its own recovery and keeps the page and candidate", async (_kind, draft, advice) => {
  const page = path.join(root.dir, "wiki/concepts/target.md");
  await mkdir(path.dirname(page), { recursive: true });
  await writeFile(page, EDITED);
  const candidate = await stageBatchCandidate(root.dir, "target", draft);
  const log = vi.spyOn(console, "log");
  await reviewApproveCommand(candidate.id, { draftContentHash: sha256Text(candidate.body) });
  expect(process.exitCode).toBe(1);
  expect(log.mock.calls.flat().join("\n")).toMatch(advice);
  expect(await readFile(page, "utf8")).toBe(EDITED);
  expect((await listCandidates(root.dir)).map(c => c.id)).toEqual([candidate.id]);
});
