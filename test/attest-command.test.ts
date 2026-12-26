/**
 * @file test/attest-command.test.ts
 * @description The `attest` command handler in-process: its `file=sha256`
 * parsing, exit codes and JSON output. The real-binary path is covered by
 * `attest-cli.test.ts`.
 */

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { attestCommand } from "../src/commands/attest.js";
import { makeLintTempRoot, type LintTempRoot } from "./fixtures/lint-temp-root.js";
import { readPersistedState, sha256Hex } from "./fixtures/state-json.js";

const PAGE_TEXT = "---\ntitle: T\nsummary: s\nsources: [a.md]\n---\nbody\n";
const SOURCE_TEXT = "source text";

let fixture: LintTempRoot;
let originalCwd = "";

beforeEach(async () => {
  fixture = await makeLintTempRoot("attest-command");
  await fixture.writeConceptPage("t", PAGE_TEXT);
  await fixture.writeSourceFile("a.md", SOURCE_TEXT);
  originalCwd = process.cwd();
  process.chdir(fixture.root);
});
afterEach(() => process.chdir(originalCwd));

describe("attestCommand", () => {
  it("returns 0 and records the attestation for matching hashes", async () => {
    const code = await attestCommand("t", { pageHash: sha256Hex(PAGE_TEXT), source: [`a.md=${sha256Hex(SOURCE_TEXT)}`] });
    expect(code).toBe(0);
    expect((await readPersistedState(fixture.root)).sources["a.md"].authored?.t.pageHash).toBe(sha256Hex(PAGE_TEXT));
  });

  it("returns 1 when a source hash does not match", async () => {
    const code = await attestCommand("t", { pageHash: sha256Hex(PAGE_TEXT), source: [`a.md=${"0".repeat(64)}`] });
    expect(code).toBe(1);
  });

  it("returns 1 for a source argument that is not file=sha256", async () => {
    expect(await attestCommand("t", { pageHash: sha256Hex(PAGE_TEXT), source: ["a.md"] })).toBe(1);
  });
});
