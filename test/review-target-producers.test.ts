/**
 * Proposals staged without a generation read (typed entity staging used by the SDK and
 * connectors, OKF import) record the page that exists at staging time, so approval
 * refuses a page created or edited afterwards.
 */
import { describe, it, expect, beforeEach } from "bun:test";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { listCandidates } from "../src/compiler/candidates.js";
import { runOkfImport } from "../src/import/run.js";
import { stageEntityPage } from "../src/trust/staging.js";
import { withObservedTarget } from "../src/review/target-precondition.js";
import { validateProfile } from "../src/profile/validate.js";
import { sha256Text } from "../src/connectors/hash.js";
import { RESEARCH_LITE_PROFILE } from "./fixtures/profile-fixtures.js";
import { makeNonRegularLeaf, NON_REGULAR_LEAF } from "./fixtures/fifo.js";
import { useTempRoot } from "./fixtures/temp-root.js";
import { useQuietBatchTests } from "./fixtures/review-batch.js";
import { approveVia } from "./fixtures/review-target-approve.js";

const root = useTempRoot();
useQuietBatchTests();
beforeEach(() => { process.exitCode = 0; });

const PAPER = "---\ntitle: Linear Attention\n---\nA paper body.\n";
const LATER = "---\ntitle: Linear Attention\n---\nWritten by a person after staging.\n";

describe("typed entity staging (SDK and connectors)", () => {
  it("records verified absence and refuses a page created afterwards", async () => {
    await stageEntityPage(root.dir, { entityType: "papers", slug: "linear", body: PAPER,
      profile: validateProfile(RESEARCH_LITE_PROFILE).profile, existingStagedCount: 0 });
    const [candidate] = await listCandidates(root.dir);
    expect(candidate?.expectTargetAbsent).toBe(true);
    const page = path.join(root.dir, "wiki/papers/linear.md");
    await mkdir(path.dirname(page), { recursive: true });
    await writeFile(page, LATER);
    expect(await approveVia(root.dir, "single", candidate!.id)).toBe(false);
    expect(await readFile(page, "utf8")).toBe(LATER);
    expect(await listCandidates(root.dir)).toHaveLength(1);
  });
});

describe("OKF import staging", () => {
  async function stageBundle(): Promise<string> {
    const bundle = path.join(root.dir, "kb");
    await mkdir(path.join(bundle, "concepts"), { recursive: true });
    await writeFile(path.join(bundle, "concepts", "a.md"), "---\ntype: concept\ntitle: A\n---\n\nBody.\n");
    await runOkfImport(root.dir, bundle, {});
    return (await listCandidates(root.dir))[0]!.id;
  }

  it("records verified absence and refuses a page created afterwards", async () => {
    const id = await stageBundle();
    expect((await listCandidates(root.dir))[0]?.expectTargetAbsent).toBe(true);
    const page = path.join(root.dir, "wiki/concepts/a.md");
    await writeFile(page, LATER);
    expect(await approveVia(root.dir, "single", id)).toBe(false);
    expect(await readFile(page, "utf8")).toBe(LATER);
  });
});

describe("withObservedTarget", () => {
  const draft = { slug: "a" };
  it("pins an existing page to its exact text", async () => {
    await writeFile(path.join(root.dir, "wiki/concepts/a.md"), LATER);
    expect(await withObservedTarget(root.dir, draft)).toMatchObject({ expectedTargetHash: sha256Text(LATER) });
  });

  it("keeps a pin the producer already recorded", async () => {
    const pinned = { slug: "a", expectedTargetHash: "x" };
    expect(await withObservedTarget(root.dir, pinned)).toBe(pinned);
  });

  it("refuses to stage when the page cannot be read, rather than guessing absence", async () => {
    await mkdir(path.join(root.dir, "wiki/concepts/a.md"));
    await expect(withObservedTarget(root.dir, draft)).rejects.toThrow();
  });

  it.each(["../x", "a/b", ""])("refuses the slug %p before building a path", async slug => {
    await expect(withObservedTarget(root.dir, { slug })).rejects.toThrow();
  });

  it("does not follow a linked page", async () => {
    await writeFile(path.join(root.dir, "outside.md"), "secret");
    await symlink(path.join(root.dir, "outside.md"), path.join(root.dir, "wiki/concepts/a.md"));
    await expect(withObservedTarget(root.dir, draft)).rejects.toThrow("unavailable");
  });

  it(`does not open a ${NON_REGULAR_LEAF} page`, async () => {
    await makeNonRegularLeaf(path.join(root.dir, "wiki/concepts/a.md"));
    await expect(withObservedTarget(root.dir, draft)).rejects.toThrow("unavailable");
  });
});
