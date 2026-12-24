/**
 * The typed-import mismatch fallback stages an untyped concept proposal that can sit over
 * an existing concept page. It records that page at staging time, so approval refuses a
 * page edited afterwards.
 */
import { it, expect, beforeEach } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { runOkfImport } from "../src/import/run.js";
import { listCandidates } from "../src/compiler/candidates.js";
import { sha256Text } from "../src/connectors/hash.js";
import { installResearchProfile } from "./fixtures/research-profile.js";
import { writeTypedBundle } from "./fixtures/okf-typed-bundle.js";
import { useTempRoot } from "./fixtures/temp-root.js";
import { useQuietBatchTests } from "./fixtures/review-batch.js";
import { approveVia } from "./fixtures/review-target-approve.js";

const root = useTempRoot();
useQuietBatchTests();
beforeEach(() => { process.exitCode = 0; });

const EXISTING = "---\ntitle: New Paper\n---\nA page that already exists.\n";
const EDITED = "---\ntitle: New Paper\n---\nEdited after the import was staged.\n";
const DOC = "---\ntype: papers\nx-llmwiki:\n  entityType: nonexistent\n  lifecycle:\n    field: stage\n    state: imported\ntitle: New Paper\nauthors:\n  - A. Author\n---\n\nImported body.\n";

async function stageFallbackOverExistingPage(): Promise<{ id: string; page: string }> {
  await installResearchProfile(root.dir);
  const page = path.join(root.dir, "wiki/concepts/inbox-thing.md");
  await mkdir(path.dirname(page), { recursive: true });
  await writeFile(page, EXISTING);
  const bundle = await writeTypedBundle(root.dir, { "inbox/thing.md": DOC });
  const report = await runOkfImport(root.dir, bundle, {});
  expect(report.typed![0]!.outcome).toBe("mismatch-fallback");
  return { id: (await listCandidates(root.dir))[0]!.id, page };
}

it("pins the existing concept page and refuses it once edited", async () => {
  const { id, page } = await stageFallbackOverExistingPage();
  expect((await listCandidates(root.dir))[0]?.expectedTargetHash).toBe(sha256Text(EXISTING));
  await writeFile(page, EDITED);
  expect(await approveVia(root.dir, "single", id)).toBe(false);
  expect(await readFile(page, "utf8")).toBe(EDITED);
  expect(await listCandidates(root.dir)).toHaveLength(1);
});

it("still approves, as an explicit review decision, while the page is unchanged", async () => {
  const { id, page } = await stageFallbackOverExistingPage();
  expect(await approveVia(root.dir, "single", id)).toBe(true);
  expect(await readFile(page, "utf8")).toContain("Imported body.");
});
