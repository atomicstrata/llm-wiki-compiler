/**
 * @file test/attest-cli.test.ts
 * @description `llmwiki attest` through the REAL binary: the hash checks, the
 * refusal on mismatch, stale detection through `status` and `refresh --dry-run`,
 * and that `rm` of an attested source leaves the authored page on disk. No
 * provider is involved.
 */

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "fs/promises";
import { existsSync } from "fs";
import { tmpdir } from "os";
import path from "path";
import { runCLI, expectCLIExit } from "./fixtures/run-cli.js";
import { sha256Hex } from "./fixtures/state-json.js";

const SLUG = "case-summary";
const STATUS_V1 = "Case is waiting on a part.";
const PAGE_TEXT = `---\ntitle: Case summary\nsummary: s\nsources: [status.md]\n---\nAuthored by hand.\n`;
const BAD_HASH = "0".repeat(64);

let root = "";
const pagePath = () => path.join(root, "wiki", "concepts", `${SLUG}.md`);
const statePath = () => path.join(root, ".llmwiki", "state.json");

/** Run `attest` for the authored page with the given page and source hashes. */
function attest(pageHash: string, sourceHash: string, extra: string[] = []) {
  return runCLI(["attest", SLUG, "--page-hash", pageHash, "--source", `status.md=${sourceHash}`, ...extra], root);
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "attest-cli-"));
  await mkdir(path.join(root, "wiki", "concepts"), { recursive: true });
  await mkdir(path.join(root, "sources"), { recursive: true });
  await writeFile(pagePath(), PAGE_TEXT);
  await writeFile(path.join(root, "sources", "status.md"), STATUS_V1);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("attest through the real binary", () => {
  it("records a matching attestation and reports the page stale once the source changes", async () => {
    expectCLIExit(await attest(sha256Hex(PAGE_TEXT), sha256Hex(STATUS_V1), ["--attested-by", "tester"]), 0);
    const recorded = JSON.parse(await readFile(statePath(), "utf8"));
    expect(recorded.sources["status.md"].authored[SLUG]).toMatchObject({ pageHash: sha256Hex(PAGE_TEXT), attestedBy: "tester" });

    const fresh = await runCLI(["status", "--json"], root);
    expectCLIExit(fresh, 0);
    expect(JSON.parse(fresh.stdout).stalePages).toEqual([]);

    await writeFile(path.join(root, "sources", "status.md"), "Part arrived.");
    const stale = JSON.parse((await runCLI(["status", "--json"], root)).stdout);
    expect(stale.stalePages).toEqual([SLUG]);
    const plan = await runCLI(["refresh", "--stale", "--dry-run"], root);
    expect(plan.stdout + plan.stderr).toContain("authored page(s) are stale");
  });

  it("refuses a wrong page hash or source hash with exit 1 and writes nothing", async () => {
    expectCLIExit(await attest(BAD_HASH, sha256Hex(STATUS_V1)), 1);
    expectCLIExit(await attest(sha256Hex(PAGE_TEXT), BAD_HASH), 1);
    expect(existsSync(statePath())).toBe(false);
  });

  it("keeps the authored page on disk when its attested source is removed", async () => {
    expectCLIExit(await attest(sha256Hex(PAGE_TEXT), sha256Hex(STATUS_V1)), 0);
    expectCLIExit(await runCLI(["rm", "status.md"], root), 0);
    expect(await readFile(pagePath(), "utf8")).toBe(PAGE_TEXT);
    expect(existsSync(path.join(root, "sources", "status.md"))).toBe(false);
  });
});
