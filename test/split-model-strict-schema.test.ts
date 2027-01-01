/**
 * @file test/split-model-strict-schema.test.ts
 * @description The dedicated extraction route against a loopback endpoint that
 * rejects `strict: true` schemas outside OpenAI's strict subset. The concept
 * schema keeps optional fields, so the route
 * must not claim strictness: the request is accepted, the optional fields stay
 * in the wire schema, and the reply is still validated locally (an invalid
 * reply publishes nothing). Scope: the endpoint's decoder constraint is
 * advisory; local validation is the authority.
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { compileAndReport } from "../src/compiler/index.js";
import { splitModelProject, type SplitModelProject } from "./fixtures/split-model-project.js";
import type { RecordingServer } from "./fixtures/split-model-server.js";
import { restoreEnv } from "./stubs.js";

let project: SplitModelProject;
let root: string;
let extract: RecordingServer;
let writer: RecordingServer;

type WireSchema = { properties: { concepts: { maxItems?: number; items: { properties: Record<string, unknown>; required: string[] } } } };
const wireSchema = (server: RecordingServer): WireSchema => server.requests[0].body.response_format!.json_schema.schema as WireSchema;

beforeEach(async () => {
  project = await splitModelProject({ dirSuffix: "extraction-strict", sourceFile: "alpha.md" });
  ({ root, extract, writer } = project);
  extract.behavior.enforceStrictSubset = true;
  spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  await project.close();
  restoreEnv();
});

describe("dedicated extraction against a strict-subset endpoint", () => {
  it("compiles without claiming strict mode and keeps the optional concept fields on the wire", async () => {
    const result = await compileAndReport(root);
    expect(result.errors).toEqual([]);
    expect(extract.requests[0].body.response_format!.json_schema.strict).not.toBe(true);
    const item = wireSchema(extract).properties.concepts.items;
    expect(item.required).toEqual(["concept", "summary", "is_new"]);
    expect(Object.keys(item.properties)).toEqual(expect.arrayContaining(["tags", "confidence", "provenance_state", "contradicted_by"]));
  });

  it("still validates the reply locally when the endpoint does not enforce the schema", async () => {
    extract.behavior.extractionContent = '{"concepts":[{"concept":"Only title"}]}';
    await expect(compileAndReport(root)).rejects.toMatchObject({ nonRetryable: true });
    expect(await readdir(path.join(root, "wiki/concepts"))).toEqual([]);
    expect(writer.requests).toHaveLength(0);
  });
});
