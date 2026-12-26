/**
 * @file test/query-page-limit.test.ts
 * @description The configurable query page limit through `generateAnswer`: every
 * selection route honors it, the option beats `LLMWIKI_QUERY_PAGE_LIMIT`,
 * unusable values are refused before any model call, the two warnings appear
 * only when earned, and the selection tool states the limit (while `search`
 * keeps its own tool).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "bun:test";
import { generateAnswer } from "../src/commands/query.js";
import { PAGE_SELECTION_TOOL } from "../src/commands/page-selection.js";
import { pickSearchRefs } from "../src/search/retrieval.js";
import type { LLMTool } from "../src/utils/provider.js";
import { llmCallCount } from "./fixtures/typed-grounding.js";
import {
  LIMIT_PAGE_IDS,
  MODEL_PICK_ROUTES,
  SELECTION_ROUTES,
  pageLimitProject,
} from "./fixtures/query-page-limit.js";

const ENV = "LLMWIKI_QUERY_PAGE_LIMIT";

let picks: string[] = [];
let offeredTools: LLMTool[] = [];

vi.mock("../src/utils/llm.js", () => ({
  callClaude: vi.fn(async (opts: { tools?: LLMTool[] }) => {
    if (!opts.tools) return "answer";
    offeredTools.push(...opts.tools);
    return JSON.stringify({ pages: picks, reasoning: "r" });
  }),
}));

let savedLimit: string | undefined;

beforeEach(() => {
  savedLimit = process.env[ENV];
  delete process.env[ENV];
  picks = [...LIMIT_PAGE_IDS];
  offeredTools = [];
});

afterEach(() => {
  if (savedLimit === undefined) delete process.env[ENV];
  else process.env[ENV] = savedLimit;
  vi.restoreAllMocks();
});

/** The warning codes of one result. */
const codes = (result: { warnings?: Array<{ code: string }> }) => (result.warnings ?? []).map((w) => w.code);

describe.each(SELECTION_ROUTES)("query page limit (%s)", (route) => {
  it.each([2, 8])("grounds on exactly the %d pages the setting allows", async (limit) => {
    process.env[ENV] = String(limit);
    const result = await generateAnswer(await pageLimitProject(route), "q");
    expect(result.pageIds).toEqual(LIMIT_PAGE_IDS.slice(0, limit));
  });

  it("lets the pageLimit option beat the setting", async () => {
    process.env[ENV] = "8";
    const result = await generateAnswer(await pageLimitProject(route), "q", { pageLimit: 3 });
    expect(result.pageIds).toHaveLength(3);
  });

  it.each([[5, 0], [6, 1]])("warns about cost only above the default (limit %d)", async (limit, times) => {
    const result = await generateAnswer(await pageLimitProject(route), "q", { pageLimit: limit });
    expect(codes(result).filter((code) => code === "query-page-limit-above-default")).toHaveLength(times);
  });
});

describe("query page-limit warnings", () => {
  it.each(MODEL_PICK_ROUTES)("names how many known picks were dropped (%s)", async (route) => {
    picks = ["concepts/unknown", ...LIMIT_PAGE_IDS.slice(0, 9)];
    const result = await generateAnswer(await pageLimitProject(route), "q");
    expect(result.warnings).toEqual([{
      code: "query-pages-dropped",
      message: "The model selected 9 pages; reading the first 5. Raise the limit with --pages or LLMWIKI_QUERY_PAGE_LIMIT.",
    }]);
  });

  it.each(MODEL_PICK_ROUTES)("is silent when only unknown ids exceed the limit (%s)", async (route) => {
    picks = ["concepts/unknown", ...LIMIT_PAGE_IDS.slice(0, 5)];
    const result = await generateAnswer(await pageLimitProject(route), "q");
    expect(result.warnings).toBeUndefined();
  });

  it("raises no drop warning when retrieval, not the model, ranked past the limit", async () => {
    const result = await generateAnswer(await pageLimitProject("chunks"), "q");
    expect(result.pageIds).toHaveLength(5);
    expect(result.warnings).toBeUndefined();
  });

  it("explains the cost of a raised limit", async () => {
    picks = [];
    const result = await generateAnswer(await pageLimitProject("page embeddings"), "q", { pageLimit: 8 });
    expect(result.warnings?.[0].message).toBe(
      "The page limit is 8, above the default of 5. Each extra page is sent to the model as input, " +
      "so a question can cost more and get closer to the model's context limit.",
    );
  });
});

describe("query page-limit values", () => {
  it.each(["0", "-1", "1.5", "abc", "51"])("refuses the setting %p before any model call", async (value) => {
    process.env[ENV] = value;
    const root = await pageLimitProject("no embeddings");
    const before = await llmCallCount();
    await expect(generateAnswer(root, "q")).rejects.toThrow(`${ENV} must be an integer from 1 to 50`);
    expect(await llmCallCount()).toBe(before);
  });

  it.each([0, -1, 1.5, Number.NaN, 51])("refuses the pageLimit option %p", async (pageLimit) => {
    const root = await pageLimitProject("no embeddings");
    await expect(generateAnswer(root, "q", { pageLimit })).rejects.toThrow("pageLimit must be an integer from 1 to 50");
  });

  it("treats a blank setting as unset", async () => {
    process.env[ENV] = "  ";
    const result = await generateAnswer(await pageLimitProject("no embeddings"), "q");
    expect(result.pageIds).toHaveLength(5);
  });
});

describe("page-selection tool", () => {
  it.each(MODEL_PICK_ROUTES)("states the configured limit to a query (%s)", async (route) => {
    await generateAnswer(await pageLimitProject(route), "q", { pageLimit: 8 });
    expect(offeredTools).toHaveLength(1);
    expect(offeredTools[0].description).toBe("Select the most relevant wiki pages to answer a question (at most 8)");
    expect(offeredTools[0].input_schema).toMatchObject({ properties: { pages: { maxItems: 8 } } });
  });

  it("leaves search's tool and results unlimited by the query setting", async () => {
    process.env[ENV] = "2";
    const { refs } = await pickSearchRefs(await pageLimitProject("no embeddings"), "q");
    expect(refs).toHaveLength(LIMIT_PAGE_IDS.length);
    expect(offeredTools).toEqual([PAGE_SELECTION_TOOL]);
  });
});
