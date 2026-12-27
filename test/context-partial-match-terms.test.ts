/**
 * Term extraction and small-wiki behavior of the partial-match fallback.
 *
 * Pins how a prompt becomes content terms (punctuation, curly apostrophes,
 * numbers and identifiers, languages without spaces), that accented text
 * matches whichever Unicode form the page stores, and that a wiki of one or
 * two pages, where nearly every term is rare, still returns nothing for an
 * unrelated question.
 */

import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdtemp, mkdir, rm } from "fs/promises";
import os from "os";
import path from "path";
import { contentTerms } from "../src/context/partial-match.js";
import { buildContextPack } from "../src/context/build.js";
import { CONCEPTS_DIR } from "../src/utils/constants.js";
import { writePage } from "./fixtures/write-page.js";

describe("contentTerms", () => {
  it("drops function words and surrounding punctuation, keeping the content terms", () => {
    expect(contentTerms("What was the median wage for $135,980?")).toEqual(["median", "wage", "135,980"]);
  });

  it("treats curly apostrophes like straight ones for function words", () => {
    expect(contentTerms("What’s the capital? It’s Paris")).toEqual(["capital", "paris"]);
  });

  it("keeps words that are topics in some wikis, such as page, table and document", () => {
    expect(contentTerms("How does a page table walk work?")).toEqual(["page", "table", "walk", "work"]);
    expect(contentTerms("document text extraction")).toEqual(["document", "text", "extraction"]);
  });

  it("reduces a possessive to the bare word", () => {
    expect(contentTerms("How long is the President’s term?")).toEqual(["long", "president", "term"]);
  });

  it("keeps numbers and identifiers whole", () => {
    expect(contentTerms("C++ and C#")).toEqual(["c++", "c#"]);
    expect(contentTerms("RFC 9110, v1.7.0 and 9.8%")).toEqual(["rfc", "9110", "v1.7.0", "9.8"]);
  });

  it("returns no terms for function words only, and one long term for text without spaces", () => {
    expect(contentTerms("what is the of and?")).toEqual([]);
    expect(contentTerms("Which companies are listed?")).toEqual(["companies", "listed"]);
    expect(contentTerms("软件开发人员的工资")).toHaveLength(1);
  });

  it("de-duplicates and caps the number of terms", () => {
    expect(contentTerms("wage wage Wage")).toEqual(["wage"]);
    const many = Array.from({ length: 100 }, (_, i) => `term${i}`).join(" ");
    expect(contentTerms(many).length).toBeLessThanOrEqual(24);
  });
});

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "context-partial-terms-"));
  await mkdir(path.join(root, CONCEPTS_DIR), { recursive: true });
});

afterEach(() => rm(root, { recursive: true, force: true }));

const seed = (slug: string, title: string, body: string) =>
  writePage(path.join(root, CONCEPTS_DIR), slug, { title, summary: "" }, body);

describe("partial match on page text", () => {
  it("matches an accented word whichever Unicode form the page stores", async () => {
    await seed("cafe", "Cafe Notes", "The cafe\u0301 menu lists prices for espresso and tea.");
    const pack = await buildContextPack({ root, prompt: "What are the espresso prices at the café?" });
    expect(pack.primary.map((p) => p.id)).toEqual(["concepts/cafe"]);
  });

  it("finds a page by an identifier such as RFC 9110", async () => {
    await seed("http", "HTTP Semantics", "RFC 9110 defines the semantics of HTTP messages.");
    const pack = await buildContextPack({ root, prompt: "What does RFC 9110 define?" });
    expect(pack.primary.map((p) => p.id)).toEqual(["concepts/http"]);
  });

  it("finds a page about a page table walk for a plain question", async () => {
    await seed("mmu", "Page Table Walk", "The MMU performs a page table walk to translate a virtual address.");
    await seed("tlb", "TLB Misses", "A TLB miss triggers a hardware lookup of cached translations.");
    const pack = await buildContextPack({ root, prompt: "What happens during a page table walk?" });
    expect(pack.primary[0]?.id).toBe("concepts/mmu");
  });

  it("counts and locates a short term as a whole word, like it qualifies", async () => {
    await seed("said", "Press Notes", `${"He said it. ".repeat(22)}Later AI came up once.`);
    await seed("ai", "Machine Learning", "AI systems learn from data. Modern AI also writes text.");
    const pack = await buildContextPack({ root, prompt: "What is AI?" });
    expect(pack.primary.map((p) => p.id)).toEqual(["concepts/ai", "concepts/said"]);
    for (const page of pack.primary) expect(page.summary).toMatch(/\bAI\b/);
  });

  it("does not match on one term when a content word such as listed is in the prompt", async () => {
    await seed("private", "Private companies", "Private companies are owned by founders and investors.");
    await seed("tls", "TLS Handshake", "The handshake negotiates keys.");
    const pack = await buildContextPack({ root, prompt: "Which companies are listed?" });
    expect(pack.primary).toEqual([]);
  });

  it("returns nothing for an unrelated question on a one-page wiki", async () => {
    await seed("http", "HTTP Semantics", "RFC 9110 defines the semantics of HTTP messages.");
    const pack = await buildContextPack({ root, prompt: "What defines the boiling point of tungsten?" });
    expect(pack.primary).toEqual([]);
  });

  it("returns nothing for an unrelated question that shares a word on a two-page wiki", async () => {
    await seed("http", "HTTP Semantics", "RFC 9110 defines the semantics of HTTP messages.");
    await seed("tls", "TLS Handshake", "The handshake negotiates keys before application data flows.");
    const pack = await buildContextPack({ root, prompt: "Which handshake defines the semantics of astronauts on Mars?" });
    expect(pack.primary).toEqual([]);
  });
});
