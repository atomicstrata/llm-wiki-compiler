/**
 * @file test/page-selection-limit.test.ts
 * @description Enforces the query page-selection bound: `selectPages` must remove
 * repeated page ids and keep at most `QUERY_PAGE_LIMIT` pages when a model returns
 * more than the schema's `maxItems`, since some providers ignore or omit that hint.
 */

import { describe, it, expect, vi } from "bun:test";
import { mocked } from "./mocked.js";

vi.mock("../src/utils/llm.js", () => ({ callClaude: vi.fn() }));

const INDEX = "- concepts/p1: P1\n- concepts/p2: P2\n- concepts/p3: P3";

/** Select pages from a stubbed provider reply. */
async function selectFromReply(pages: unknown[]) {
  const { callClaude } = await import("../src/utils/llm.js");
  mocked(callClaude).mockReset();
  mocked(callClaude).mockResolvedValue(JSON.stringify({ pages, reasoning: "picked" }));
  const { selectPages } = await import("../src/commands/page-selection.js");
  return selectPages("Which pages?", INDEX);
}

describe("selectPages page limit", () => {
  it("caps an oversized model reply at QUERY_PAGE_LIMIT", async () => {
    const reply = await selectFromReply([
      "concepts/p1", "concepts/p2", "concepts/p3", "concepts/p4", "concepts/p5", "concepts/p6", "concepts/p7",
    ]);
    expect(reply).toEqual({
      pages: ["concepts/p1", "concepts/p2", "concepts/p3", "concepts/p4", "concepts/p5"],
      reasoning: "picked",
    });
  });

  it("removes repeated page ids before applying the limit", async () => {
    const reply = await selectFromReply([
      "concepts/p1", "concepts/p1", "concepts/p2", "concepts/p3", "concepts/p4", "concepts/p5", "concepts/p6",
    ]);
    expect(reply.pages).toEqual(["concepts/p1", "concepts/p2", "concepts/p3", "concepts/p4", "concepts/p5"]);
  });

  it("ignores non-string page ids when counting and deduplicating", async () => {
    const reply = await selectFromReply([42, null, "concepts/p1", { id: "concepts/p2" }, "concepts/p1", "concepts/p3"]);
    expect(reply.pages).toEqual(["concepts/p1", "concepts/p3"]);
  });

  it("states the page limit in the tool description", async () => {
    const { QUERY_PAGE_LIMIT } = await import("../src/utils/constants.js");
    const { PAGE_SELECTION_TOOL } = await import("../src/commands/page-selection.js");
    expect(PAGE_SELECTION_TOOL.description).toContain(String(QUERY_PAGE_LIMIT));
  });
});