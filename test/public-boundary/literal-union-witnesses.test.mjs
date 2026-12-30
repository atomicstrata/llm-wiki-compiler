/**
 * @file test/public-boundary/literal-union-witnesses.test.mjs
 * @description Witnesses for the shape check's literal-union policies
 * (`scripts/public-boundary/literal-unions.mjs`). A policy may accept exactly
 * the listed new string literals of one output union. Each case compares two
 * small source trees with the gate's own comparison: the listed code passes,
 * and a second code, a removed code, an unrelated change of the type that
 * holds the union, or a policy that does not match the trees fails. Plain
 * JavaScript on purpose: it imports the gate's `.mjs` modules directly.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { afterEach, beforeEach } from "../config/storage-profile-hooks.js";
import { withBaselineUnions } from "../../scripts/public-boundary/literal-unions.mjs";
import { compareShapes } from "../../scripts/public-boundary/shapes.mjs";

const MODULE = "src/types.ts";
const FACADES = ["src/core-index.ts", "src/index.ts"];
const BASELINE = 'type Code = "one" | "two";\nexport interface Pack { warnings: Code[]; note?: string }';
const ADDED = BASELINE.replace('"two"', '"two"\n  // a comment\n  | "three"');
const POLICY = { declaration: { module: MODULE, name: "Code" }, reason: "only the library writes a warning", addedLiterals: ["three"], affects: ["core:Pack", "root:Pack"] };

let baselineDir;
let root;

/** Compare a candidate `types.ts` with the baseline's under the given literal-union policies, over the given exported names. */
function compare(candidate, outputLiteralUnions = [POLICY], baseline = BASELINE, names = ["Pack"]) {
  for (const [dir, types] of [[baselineDir, baseline], [root, candidate]]) {
    mkdirSync(path.join(dir, "src"), { recursive: true });
    for (const facade of FACADES) writeFileSync(path.join(dir, facade), `export { ${names.map((name) => `type ${name}`).join(", ")} } from "./types.js";\n`);
    writeFileSync(path.join(dir, MODULE), types);
  }
  const facades = { core: { internal: FACADES[0], public: FACADES[0] }, root: { internal: FACADES[1], public: FACADES[1] } };
  const manifest = { publicRelease: { stageDir: ".public-release/stage" }, packageEntries: {}, surface: { facades, shapePolicies: { outputLiteralUnions } } };
  return compareShapes(root, manifest, baselineDir, { core: names, root: names });
}

/** The distinct `direction:name` pairs of a result's findings. */
const findingsOf = (result) => [...new Set(result.findings.map((finding) => `${finding.direction}:${finding.name}`))].sort();

const FORWARD = "baseline-accepts-candidate:Pack";
const REJECTED = `policy:${MODULE}:Code`;

describe("a literal-union policy", () => {
  beforeEach(() => {
    baselineDir = mkdtempSync(path.join(os.tmpdir(), "union-baseline-"));
    root = mkdtempSync(path.join(os.tmpdir(), "union-candidate-"));
  });
  afterEach(() => { for (const dir of [baselineDir, root]) rmSync(dir, { recursive: true, force: true }); });

  it("accepts exactly the listed code, which fails without the policy", () => {
    expect(findingsOf(compare(ADDED, []))).toEqual([FORWARD]);
    const result = compare(ADDED);
    expect(result.findings).toEqual([]);
    expect(result.literalUnions).toEqual([`${MODULE}:Code`]);
  });

  it.each([
    ["a second new code", ADDED.replace('"three"', '"three" | "four"'), "the candidate adds four, three, not exactly three"],
    ["a removed code", ADDED.replace('"one" | ', ""), "the candidate removes one"],
    ["a member that is not a string literal", ADDED.replace('"three"', '"three" | (string & {})'), "both trees must declare"],
  ])("is rejected for %s, and the change is still reported", (_label, candidate, reason) => {
    const result = compare(candidate);
    expect(findingsOf(result)).toEqual(expect.arrayContaining([FORWARD, REJECTED]));
    expect(result.rejectedPolicies[0].reason).toContain(reason);
    expect(result.literalUnions).toEqual([]);
  });

  it("is rejected when the code was never added", () => {
    expect(findingsOf(compare(BASELINE))).toEqual([REJECTED]);
  });

  it("does not hide another change of the type that holds the union", () => {
    expect(findingsOf(compare(ADDED.replace("note?: string", "note?: string; extra: number")))).toEqual(["candidate-accepts-baseline:Pack"]);
    expect(findingsOf(compare(ADDED.replace("; note?: string", "")))).toEqual(["baseline-keys-retained:Pack"]);
  });

  it("does not cover an export it does not list, such as one that takes the code as input", () => {
    const withInput = (types) => `${types}\nexport type Handlers = (handlers: Record<Code, () => void>) => void;`;
    const names = ["Pack", "Handlers"];
    expect(findingsOf(compare(withInput(ADDED), [POLICY], withInput(BASELINE), names))).toEqual(["baseline-accepts-candidate:Handlers"]);
  });

  it("is reported when a listed export is not affected", () => {
    const policy = { ...POLICY, affects: [...POLICY.affects, "root:Other"] };
    expect(findingsOf(compare(ADDED, [policy]))).toEqual(["policy:root:Other"]);
  });

  it("does not take a literal with a comma for two literals", () => {
    const result = compare(ADDED.replace('"three"', '"three,four"'), [{ ...POLICY, addedLiterals: ["three", "four"] }]);
    expect(findingsOf(result)).toEqual(expect.arrayContaining([FORWARD, REJECTED]));
  });

  it.each([
    ["an unknown field", [{ ...POLICY, extra: true }]],
    ["no reason", [{ ...POLICY, reason: "" }]],
    ["no literals", [{ ...POLICY, addedLiterals: [] }]],
    ["no affected exports", [{ ...POLICY, affects: [] }]],
    ["a module path that is not in its plain form", [{ ...POLICY, declaration: { module: "src/./types.ts", name: "Code" } }]],
    ["a second policy, even for another union", [POLICY, { ...POLICY, declaration: { module: MODULE, name: "Other" } }]],
    ["another module", [{ ...POLICY, declaration: { module: "src/other.ts", name: "Code" } }]],
  ])("is rejected with %s", (_label, policies) => {
    const result = compare(ADDED, policies);
    expect(result.rejectedPolicies).toHaveLength(policies.length);
    expect(findingsOf(result)).toContain(FORWARD);
  });
});

describe("the baseline's union in the candidate's text", () => {
  it("is put in place by position, whatever the order of the edits", () => {
    const edits = [{ start: 0, end: 1, text: "xx" }, { start: 2, end: 3, text: "yy" }];
    expect(withBaselineUnions("a b", edits)).toBe("xx yy");
    expect(withBaselineUnions("a b", [...edits].reverse())).toBe("xx yy");
  });
});
