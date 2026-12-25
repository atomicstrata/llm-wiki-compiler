/**
 * `wiki.promoteStagedPage` applies a typed proposal with overwrite allowed, so it must
 * first check the page the proposal recorded, under the held lock, like every other
 * way a candidate is applied.
 */
import { describe, it, expect } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createWiki } from "../src/sdk/wiki.js";
import { listCandidates } from "../src/compiler/candidates.js";
import { CandidateTargetChangedError } from "../src/trust/promote.js";
import { sha256Text } from "../src/connectors/hash.js";
import { buildResearchLiteProject } from "./fixtures/profile-fixtures.js";
import { stageBatchCandidate } from "./fixtures/review-batch.js";
import { useTempRoot } from "./fixtures/temp-root.js";

const root = useTempRoot();
const ORIGINAL = "---\ntitle: Linear Attention\n---\n\nOriginal.\n";
const EDITED = "---\ntitle: Linear Attention\n---\n\nEdited by a person after staging.\n";
const page = () => path.join(root.dir, "wiki/papers/linear.md");

async function plant(text: string): Promise<void> {
  await mkdir(path.dirname(page()), { recursive: true });
  await writeFile(page(), text);
}

describe("promoteStagedPage", () => {
  it("refuses a page created after the absent observation, keeping page and candidate", async () => {
    await buildResearchLiteProject(root.dir);
    const wiki = createWiki({ root: root.dir });
    const staged = await wiki.stageEntityPage({ entityType: "papers", slug: "linear", body: ORIGINAL });
    await plant(EDITED);
    await expect(wiki.promoteStagedPage(staged.id)).rejects.toBeInstanceOf(CandidateTargetChangedError);
    expect(await readFile(page(), "utf8")).toBe(EDITED);
    expect((await listCandidates(root.dir)).map(c => c.id)).toEqual([staged.id]);
  });

  it("refuses an edit made after the proposal recorded the page, and promotes while it is unchanged", async () => {
    await buildResearchLiteProject(root.dir);
    await plant(ORIGINAL);
    const wiki = createWiki({ root: root.dir });
    const candidate = await stageBatchCandidate(root.dir, "linear", {
      targetEntityType: "papers", body: "---\ntitle: Linear Attention\n---\n\nProposed.\n", expectedTargetHash: sha256Text(ORIGINAL),
    });
    await plant(EDITED);
    await expect(wiki.promoteStagedPage(candidate.id)).rejects.toBeInstanceOf(CandidateTargetChangedError);
    expect(await readFile(page(), "utf8")).toBe(EDITED);
    await plant(ORIGINAL);
    await wiki.promoteStagedPage(candidate.id);
    expect(await readFile(page(), "utf8")).toContain("Proposed.");
    expect(await listCandidates(root.dir)).toEqual([]);
  });

  it("promotes a still-absent target", async () => {
    await buildResearchLiteProject(root.dir);
    const wiki = createWiki({ root: root.dir });
    const staged = await wiki.stageEntityPage({ entityType: "papers", slug: "linear", body: ORIGINAL });
    await wiki.promoteStagedPage(staged.id);
    expect(await readFile(page(), "utf8")).toBe(ORIGINAL);
  });
});
