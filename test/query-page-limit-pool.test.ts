/**
 * @file test/query-page-limit-pool.test.ts
 * @description The candidate pools behind the query page limit: up to the
 * default they keep their fixed sizes, and a raised limit grows them until every
 * selection route can supply that many distinct pages.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "bun:test";
import { generateAnswer } from "../src/commands/query.js";
import { queryPoolSizes } from "../src/commands/query-page-limit.js";
import {
  SELECTION_ROUTES,
  limitPageIds,
  longPageProject,
  pageLimitProject,
} from "./fixtures/query-page-limit.js";

const ENV = "LLMWIKI_QUERY_PAGE_LIMIT";
const PAGE_COUNT = 40;
/** Above both of today's pools: 30 chunk candidates and 15 page candidates. */
const RAISED_LIMIT = 35;
/** Above the 12 kept excerpts, and more pages than the long ones fill. */
const LONG_PAGE_LIMIT = 20;

let offeredIndex = "";

vi.mock("../src/utils/llm.js", () => ({
  callClaude: vi.fn(async (opts: { tools?: unknown[]; messages: Array<{ content: string }> }) => {
    if (!opts.tools) return "answer";
    offeredIndex = opts.messages[0].content;
    return JSON.stringify({ pages: limitPageIds(PAGE_COUNT), reasoning: "r" });
  }),
}));

let savedLimit: string | undefined;

beforeEach(() => {
  savedLimit = process.env[ENV];
  delete process.env[ENV];
  offeredIndex = "";
});

afterEach(() => {
  if (savedLimit === undefined) delete process.env[ENV];
  else process.env[ENV] = savedLimit;
  vi.restoreAllMocks();
});

/** How many candidate bullets the selector was offered. */
const offeredCount = () => offeredIndex.match(/\*\*concepts\//g)?.length;

describe("query candidate pool sizes", () => {
  it.each([1, 2, 3, 4, 5])("keeps the fixed sizes at limit %d", (limit) => {
    expect(queryPoolSizes(limit)).toEqual({ chunkCandidates: 30, chunkKeep: 12, pageCandidates: 15 });
  });

  it.each([
    [6, { chunkCandidates: 36, chunkKeep: 12, pageCandidates: 18 }],
    [30, { chunkCandidates: 180, chunkKeep: 60, pageCandidates: 90 }],
    [50, { chunkCandidates: 300, chunkKeep: 100, pageCandidates: 150 }],
  ])("grows them with limit %d", (limit, sizes) => {
    expect(queryPoolSizes(limit)).toEqual(sizes);
  });
});

describe("query pools at the default limit", () => {
  it("keeps 12 excerpts from the chunk route", async () => {
    const result = await generateAnswer(await pageLimitProject("chunks", PAGE_COUNT), "q", { debug: true });
    expect(result.debug?.chunks).toHaveLength(12);
    // Equal scores rank in id order, so the first five sort as text.
    expect(result.pageIds).toEqual([0, 1, 10, 11, 12].map((n) => `concepts/page-${n}`));
  });

  it("offers the model 15 page candidates", async () => {
    await generateAnswer(await pageLimitProject("page embeddings", PAGE_COUNT), "q");
    expect(offeredCount()).toBe(15);
  });

  it("adds no further pages when long pages fill the excerpts", async () => {
    const result = await generateAnswer(await longPageProject(), "q", { debug: true });
    expect(result.debug?.chunks).toHaveLength(12);
    expect(result.pageIds).toEqual(limitPageIds(2));
  });
});

describe("query pools at a raised limit", () => {
  it.each(SELECTION_ROUTES)("reads that many distinct pages (%s)", async (route) => {
    const root = await pageLimitProject(route, PAGE_COUNT);
    const result = await generateAnswer(root, "q", { pageLimit: RAISED_LIMIT });
    expect(result.pageIds).toHaveLength(RAISED_LIMIT);
    expect(new Set(result.pageIds).size).toBe(RAISED_LIMIT);
  });

  it("reaches the limit when long pages would fill the excerpts", async () => {
    const result = await generateAnswer(await longPageProject(), "q", { pageLimit: LONG_PAGE_LIMIT });
    expect(result.pageIds).toHaveLength(LONG_PAGE_LIMIT);
    expect(new Set(result.pageIds).size).toBe(LONG_PAGE_LIMIT);
  });
});
