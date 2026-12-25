/**
 * Embeddings-on behavior of the partial-match fallback.
 *
 * The fallback is a last resort: it runs only when strict lexical search,
 * exact slug/title and semantic retrieval together found no page. When
 * semantic search already filled the pack it must not add partial hits.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "bun:test";
import { mocked } from "./mocked.js";
import { mkdtemp, rm } from "fs/promises";
import os from "os";
import path from "path";
import { buildContextPack } from "../src/context/build.js";
import { retrieveSemanticChunks } from "../src/context/retrieval.js";
import type { SemanticRetrievalOutcome } from "../src/context/retrieval.js";
import { QUESTIONS, seedPartialMatchWiki } from "./fixtures/partial-match-wiki.js";

const NO_HITS: SemanticRetrievalOutcome = { hits: [], warning: null, staleEntriesDetected: false };
vi.mock("../src/context/retrieval.js", () => ({ retrieveSemanticChunks: vi.fn(async () => NO_HITS) }));
const mockedRetrieve = mocked(retrieveSemanticChunks);

let root: string;

/** Fresh wiki and an empty semantic result before each test. */
async function setUp(): Promise<void> {
  mockedRetrieve.mockReset();
  mockedRetrieve.mockResolvedValue({ ...NO_HITS, hits: [] });
  root = await mkdtemp(path.join(os.tmpdir(), "context-partial-sem-"));
  await seedPartialMatchWiki(root);
}

beforeEach(setUp);
afterEach(() => rm(root, { recursive: true, force: true }));

describe("partial-match fallback with embeddings", () => {
  it("does not run when semantic retrieval already chose a page", async () => {
    mockedRetrieve.mockResolvedValue({
      hits: [{ pageId: "concepts/education-requirements", slug: "education-requirements", text: "chunk", score: 0.9, contentHash: "h" }],
      warning: null,
      staleEntriesDetected: false,
    });
    const pack = await buildContextPack({ root, prompt: QUESTIONS[0].question });
    expect(pack.primary.map((p) => p.id)).toEqual(["concepts/education-requirements"]);
    expect(pack.warnings.map((w) => w.code)).not.toContain("partial-match");
  });

  it("still runs when the embedding store yielded no page", async () => {
    mockedRetrieve.mockResolvedValue({ hits: [], warning: "embedding-store-missing", staleEntriesDetected: false });
    const pack = await buildContextPack({ root, prompt: QUESTIONS[0].question });
    expect(pack.primary[0]?.id).toBe(QUESTIONS[0].pageId);
    expect(pack.warnings.map((w) => w.code)).toContain("partial-match");
  });
});
