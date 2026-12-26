/**
 * @file test/attest-compile-cli.test.ts
 * @description An ordinary `llmwiki compile` through the real binary, with a
 * mocked provider, after an authored page was attested against a source no
 * compile had processed: the compile must extract that source, and the
 * authored page's bytes and attestation must survive it, including when the
 * extracted concept has the authored page's slug.
 */

import { describe, it, expect } from "bun:test";
import { readFile, writeFile, mkdir } from "fs/promises";
import path from "path";
import { runCLI, expectCLIExit } from "./fixtures/run-cli.js";
import { useAimockLifecycle, mockOpenAIEnv } from "./fixtures/aimock-helper.js";
import { stubAlphaCompile, setupProject, ALPHA_SOURCE } from "./fixtures/reroute-cli-helper.js";
import { sha256Hex } from "./fixtures/state-json.js";

const aimock = useAimockLifecycle("attest-compile");
const TIMEOUT = 90_000;
const SOURCE_FILE = "intro.md";

/** A project whose only source is attested by an authored page named `slug`. */
async function attestedProject(slug: string): Promise<{ cwd: string; pageText: string; env: NodeJS.ProcessEnv }> {
  const handle = await aimock.start();
  stubAlphaCompile(handle);
  const cwd = await setupProject(await aimock.makeWorkspace(ALPHA_SOURCE, SOURCE_FILE));
  const pageText = `---\ntitle: Authored\nsummary: s\nsources: [${SOURCE_FILE}]\n---\nWritten by hand.\n`;
  await mkdir(path.join(cwd, "wiki", "concepts"), { recursive: true });
  await writeFile(path.join(cwd, "wiki", "concepts", `${slug}.md`), pageText);
  const attest = await runCLI(
    ["attest", slug, "--page-hash", sha256Hex(pageText), "--source", `${SOURCE_FILE}=${sha256Hex(ALPHA_SOURCE)}`], cwd);
  expectCLIExit(attest, 0);
  return { cwd, pageText, env: mockOpenAIEnv(handle) };
}

const readState = async (cwd: string) => JSON.parse(await readFile(path.join(cwd, ".llmwiki", "state.json"), "utf8"));

describe("compile after attestation, through the real binary", () => {
  it("extracts the attested source and keeps the authored page and its attestation", async () => {
    const { cwd, pageText, env } = await attestedProject("hand-note");
    expectCLIExit(await runCLI(["compile"], cwd, env), 0);

    expect(await readFile(path.join(cwd, "wiki", "concepts", "alpha.md"), "utf8")).toContain("Body paragraph");
    expect(await readFile(path.join(cwd, "wiki", "concepts", "hand-note.md"), "utf8")).toBe(pageText);
    const entry = (await readState(cwd)).sources[SOURCE_FILE];
    expect(entry.concepts).toEqual(["alpha"]);
    expect(entry.hash).toBe(sha256Hex(ALPHA_SOURCE));
    expect(entry.authored["hand-note"].pageHash).toBe(sha256Hex(pageText));
    const status = JSON.parse((await runCLI(["status", "--json"], cwd, env)).stdout);
    expect(status.pendingChanges).toEqual([]);
    expect(status.stalePages).toEqual([]);
  }, TIMEOUT);

  it("never overwrites an authored page whose slug the extraction also produces", async () => {
    const { cwd, pageText, env } = await attestedProject("alpha");
    const result = await runCLI(["compile"], cwd, env);

    expect(await readFile(path.join(cwd, "wiki", "concepts", "alpha.md"), "utf8"), result.stdout + result.stderr).toBe(pageText);
    const entry = (await readState(cwd)).sources[SOURCE_FILE];
    expect(entry.authored.alpha.pageHash).toBe(sha256Hex(pageText));
    // The source was processed (hash recorded) but owns no compiled page.
    expect(entry).toMatchObject({ hash: sha256Hex(ALPHA_SOURCE), concepts: [] });
    expect(entry.compiledAt).not.toBe("");
  }, TIMEOUT);
});
