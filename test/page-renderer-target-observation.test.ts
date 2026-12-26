/**
 * The live-page observation `renderMergedPage` reports for approval's precondition. It
 * comes from the snapshot the prompt used, taken before the model call: a later change
 * (including a page appearing during generation) must not move the binding.
 */
import { vi, describe, it, expect } from "bun:test";
import { mocked } from "./mocked.js";
import { callClaude } from "../src/utils/llm.js";
import { renderMergedPage } from "../src/compiler/page-renderer.js";
import { sha256Text } from "../src/connectors/hash.js";
import type { CompileAccess } from "../src/compiler/compile-access.js";

vi.mock("../src/utils/llm.js", () => ({ callClaude: vi.fn() }));

const SCHEMA = { defaultKind: "concept" } as Parameters<typeof renderMergedPage>[2];
const ENTRY = { slug: "t", concept: { concept: "T", summary: "s", is_new: true, tags: [] }, sourceFiles: ["a.md"], combinedContent: "a" };

/** The only members rendering touches; `page` is what the confined read returns, `listed` the concept listing. */
function access(page: string, listed: string[], onModelCall?: () => void): CompileAccess {
  mocked(callClaude).mockImplementation(async () => { onModelCall?.(); return "Body."; });
  return { readConceptPage: async () => page, listConceptPageFiles: async () => listed,
    listConceptTitles: async () => [] } as unknown as CompileAccess;
}

describe("renderMergedPage target observation", () => {
  it("binds a non-empty page to its exact text", async () => {
    expect((await renderMergedPage(access("old page\n", ["t.md"]), ENTRY, SCHEMA)).target)
      .toEqual({ expectedTargetHash: sha256Text("old page\n") });
  });

  it("binds a verified-absent page to expect-absent", async () => {
    expect((await renderMergedPage(access("", []), ENTRY, SCHEMA)).target).toEqual({ expectTargetAbsent: true });
  });

  it("binds a listed but empty (or unreadable) page to the empty text, never to absence", async () => {
    expect((await renderMergedPage(access("", ["t.md"]), ENTRY, SCHEMA)).target)
      .toEqual({ expectedTargetHash: sha256Text("") });
  });

  it.each([["absent", "", []], ["empty", "", ["t.md"]], ["new beside others", "", ["a.md", "b.md"]]])(
    "enumerates the concept directory exactly once for a %s target", async (_name, page, listed) => {
      let listings = 0;
      const counted = { ...access(page, listed), listConceptPageFiles: async () => { listings++; return listed; } } as unknown as CompileAccess;
      await renderMergedPage(counted, ENTRY, SCHEMA);
      expect(listings).toBe(1);
    });

  it("never rebinds after the model call: the page is read and listed once, before it", async () => {
    const order: string[] = [];
    const base = access("old", ["t.md"], () => order.push("model"));
    const reads = { ...base, readConceptPage: async () => { order.push("read"); return "old"; },
      listConceptPageFiles: async () => { order.push("list"); return ["t.md"]; } } as unknown as CompileAccess;
    await renderMergedPage(reads, ENTRY, SCHEMA);
    expect(order.filter(step => step !== "list")).toEqual(["read", "model"]);
    expect(order.filter(step => step === "read")).toHaveLength(1);
  });
});
