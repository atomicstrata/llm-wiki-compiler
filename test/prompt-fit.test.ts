/**
 * @file What a run with a prompt limit leaves out of one request, in which
 * order, and how it shares the room between texts.
 */
import { describe, expect, it } from "bun:test";
import { cutText, fairShares, fitPageRequest, fitSeedPageRequest, fitSourceRequest, requiredSourceBytes, requirePagesFit, type ModelRequest, type PagePromptParts } from "../src/compiler/prompt-fit.js";
import { formatSlices } from "../src/compiler/prompt-budget.js";
import { assertRequestFits, PromptLimitError, requestBytes, utf8Bytes, withPromptLimit, type LeftOutOfPrompt } from "../src/utils/prompt-limit.js";

const NO_LIMIT = Number.MAX_SAFE_INTEGER;

/** The value `build` makes under `limit`, and what was left out for it. */
async function under<T>(limit: number, build: () => T): Promise<{ value: T; leftOut: LeftOutOfPrompt[] }> {
  const { value, leftOut } = await withPromptLimit(limit, async () => ({ value: build() }));
  return { value, leftOut: leftOut! };
}

/**
 * What `build` makes under every limit from the whole request down to one that
 * refuses it. Each is within its limit, and the refusal's own size works.
 */
async function sweep<T extends ModelRequest | { request: ModelRequest }>(prompt: string, build: () => T): Promise<{ limit: number; value: T }[]> {
  const sizeOf = (value: T): number => requestBytes("request" in value ? value.request : value as ModelRequest);
  const fitted: { limit: number; value: T }[] = [];
  for (let limit = sizeOf(build()); ; limit -= 1) {
    const outcome = await under(limit, build).catch((error: PromptLimitError) => error);
    if (outcome instanceof PromptLimitError) {
      expect(outcome.prompts).toEqual([{ prompt, name: expect.any(String), bytes: limit + 1 }]);
      return fitted;
    }
    expect(sizeOf(outcome.value)).toBeLessThanOrEqual(limit);
    fitted.push({ limit, value: outcome.value });
  }
}

const lines = (count: number, text: string): string => Array.from({ length: count }, (_, line) => `${text} ${line + 1}`).join("\n");

/** A page's text from `sources`, with something of every other part. */
function partsOf(sources: Record<string, string>): PagePromptParts {
  const sourceSlices = Object.entries(sources).map(([file, content]) => ({ file, content }));
  return {
    slug: "topic", concept: "Topic", sourceSlices, combinedContent: formatSlices(sourceSlices),
    existingPage: `EXISTING ${"e".repeat(300)}`,
    relatedPages: ["one", "two"].map((slug) => ({ slug, content: `RELATED-${slug} ${"r".repeat(300)}` })),
    linkTargets: ["LINK-TARGET"],
  };
}

const pageBytes = (parts: PagePromptParts): number => requestBytes(fitPageRequest(parts).request);

describe("sharing room between texts", () => {
  it("keeps short texts whole and gives the rest equal shares, whatever their order", () => {
    expect(fairShares([10, 500, 400], 210)).toEqual([10, 100, 100]);
    expect(fairShares([400, 10, 500], 210)).toEqual([100, 10, 100]);
    expect(fairShares([10, 20], 100)).toEqual([10, 20]);
  });

  it("cuts within the room, between characters, at a line's end when there is one", () => {
    const long = "漢字".repeat(200);
    const cut = cutText(long, 301);
    expect(utf8Bytes(cut)).toBeLessThanOrEqual(301);
    expect(long.startsWith(cut.split("\n")[0]!)).toBe(true);
    expect(cut.split("\n")[0]!.length).toBeGreaterThan(50);
    expect(cutText(lines(100, "line"), 301).split("\n").at(-2)).toMatch(/^line \d+$/);
  });
});

describe("a page's request", () => {
  const parts = partsOf({ "a.md": lines(80, "alpha"), "b.md": "beta" });
  const whole = pageBytes(parts);

  it("loses related pages, link targets, the existing page, then source text, and no more than it must", async () => {
    const lost = async (limit: number) => (await under(limit, () => fitPageRequest(parts))).leftOut.map(({ part, from }) => from ? `${part} ${from}` : part);
    const bare = pageBytes({ ...parts, relatedPages: [], linkTargets: [], existingPage: "" });
    expect(await lost(whole)).toEqual([]);
    expect(await lost(whole - 1)).toEqual(["related-page two"]);
    expect(await lost(bare)).toEqual(["existing-page", "link-targets", "related-page one", "related-page two"]);
    expect(await lost(bare - 1)).toEqual(["existing-page", "link-targets", "related-page one", "related-page two", "source-text a.md"]);
  });

  it("keeps the source's line numbers and reports how much of the source is missing", async () => {
    const bare = pageBytes({ ...parts, relatedPages: [], linkTargets: [], existingPage: "" });
    const { value, leftOut } = await under(bare - 200, () => fitPageRequest(parts));
    expect(requestBytes(value.request)).toBeLessThanOrEqual(bare - 200);
    expect(value.combinedContent).toContain(" 1 | alpha 1\n 2 | alpha 2\n");
    expect(value.combinedContent).toContain("1 | beta");
    const shown = value.combinedContent.match(/^ *\d+ \| alpha \d+$/gm)!.length;
    const missing = lines(80, "alpha").split("\n").slice(shown).map((line) => `\n${line}`).join("");
    expect(leftOut.at(-1)).toEqual({ prompt: "page", name: "topic", part: "source-text", from: "a.md", bytes: missing.length });
  });

  it.each(["\n", "\r\n"])("keeps text after the frontmatter of every source, however long that is, with line ends %j", async (lineEnd) => {
    const header = (note: number): string => `---\ntitle: Note ${note}\nsource: https://example.org/${"x".repeat(note * 90)}\n---\n\n`.replaceAll("\n", lineEnd);
    const many = partsOf(Object.fromEntries(Array.from({ length: 12 }, (_, note) => [`note-${note}.md`, `${header(note)}Alpha is the topic of note ${note}. ${"More follows. ".repeat(60)}`])));
    for (const { value } of await sweep("page", () => fitPageRequest(many))) {
      expect(value.combinedContent.match(/\| Alpha is the topic of note \d+\./g)).toHaveLength(12);
    }
  });

  it("keeps some text of each of many sources", async () => {
    const many = partsOf(Object.fromEntries(Array.from({ length: 20 }, (_, note) => [`note-${note}.md`, `Alpha is the topic of note ${note}. ${"More follows. ".repeat(60)}`])));
    for (const { value } of await sweep("page", () => fitPageRequest(many))) {
      expect(value.combinedContent.match(/^1 \| Alpha is the topic of note \d+\./gm)).toHaveLength(20);
    }
  });
});

it("a refused page counts a source once, even when it named the page twice", async () => {
  const slice = { file: "a.md", content: lines(80, "alpha") };
  const refused = under(1_000, () => requirePagesFit([{ slug: "topic", concept: "Topic", sourceSlices: [slice, slice] }]));
  await expect(refused).rejects.toMatchObject({ prompts: [{ prompt: "page", name: "topic", sources: 1 }] });
});

describe("the request that reads a source", () => {
  const index = ["# Knowledge Wiki", "", "## Concepts", "", ...Array.from({ length: 30 }, (_, page) => `- **[[page-${page}|Page ${page}]]** — SUMMARY ${page}`), "", "## Papers", "", "- **[Paper](papers/p.md)** — `papers/p`", "", "_31 pages_", ""].join("\n");
  const read = () => fitSourceRequest("a.md", "SOURCE TEXT", index, []);
  const whole = requestBytes(read());

  it("loses everything but the names of concept pages first", async () => {
    const { value, leftOut } = await under(whole - 1, read);
    expect(value.system).not.toContain("SUMMARY");
    const names = Array.from({ length: 30 }, (_, page) => `- **[[page-${page}|Page ${page}]]**`).join("\n");
    for (const kept of [`${names}\n`, "SOURCE TEXT"]) expect(value.system).toContain(kept);
    expect(leftOut).toEqual([{ prompt: "source", name: "a.md", part: "index-summaries", bytes: utf8Bytes(index) - utf8Bytes(names) }]);
  });

  it("keeps no line of a summary, whatever the summary holds", async () => {
    const summary = "Graphs connect nodes.\n- **[RFC 9110](https://example.org/rfc)** explains more.\n\n## Heading\n- A bullet.";
    const pages = `# Knowledge Wiki\n\n## Concepts\n\n- **[[graphs|Graphs]]** — ${summary}\n- **[[trees|Trees]]** — A tree.\n`;
    const full = requestBytes(fitSourceRequest("a.md", "SOURCE TEXT", pages, []));
    const { value } = await under(full - 1, () => fitSourceRequest("a.md", "SOURCE TEXT", pages, []));
    expect(value.system).toContain("\n\n- **[[graphs|Graphs]]**\n- **[[trees|Trees]]**\n");
    for (const lost of ["RFC 9110", "## Heading", "A bullet"]) expect(value.system).not.toContain(lost);
  });

  it("counts all of an index without page names, and not the compiler's own note", async () => {
    const typed = `# Knowledge Wiki\n\n## Papers\n\n${lines(5, "- **[Paper](papers/p.md)** — `papers/p`")}\n`;
    const full = requestBytes(fitSourceRequest("a.md", "SOURCE TEXT", typed, []));
    const { leftOut } = await under(full - 1, () => fitSourceRequest("a.md", "SOURCE TEXT", typed, []));
    expect(leftOut).toEqual([{ prompt: "source", name: "a.md", part: "index-summaries", bytes: utf8Bytes(typed) }]);
  });

  it("then loses names, says so, and never the source", async () => {
    const { value, leftOut } = await under(whole - 1100, read);
    expect(requestBytes(value)).toBeLessThanOrEqual(whole - 1100);
    expect(value.system.match(/^- \*\*\[/gm)!.length).toBeLessThan(31);
    expect(value.system).toContain("- **[[page-0|Page 0]]**");
    expect(value.system).toContain("(More pages exist but are not listed.)");
    expect(value.system).toContain("SOURCE TEXT");
    expect(leftOut.map(({ part }) => part)).toEqual(["index-summaries", "index-titles"]);
  });

  it.each([["many pages", index], ["one page", "## Concepts\n\n- **[[ai|AI]]** — Sum"], ["no pages", ""]])("is within every limit, or refused with a size that works, with %s", async (_label, pages) => {
    const fitted = await sweep("source", () => fitSourceRequest("a.md", "SOURCE TEXT", pages, []));
    for (const { value } of fitted) expect(value.system.endsWith("SOURCE TEXT")).toBe(true);
    // The check before the first request agrees with the request itself.
    expect(Math.min(...fitted.map(({ limit }) => limit))).toBe(requiredSourceBytes("SOURCE TEXT", pages, []));
  });
});

describe("a seed page's request", () => {
  const seed = { title: "Overview", kind: "overview", summary: "All." } as const;
  const rule = { minWikilinks: 0, description: "An overview." };
  const related = [{ slug: "long", content: lines(100, "long page") }, { slug: "short", content: "short page" }];

  it("shares the room between its pages and names those that were cut", async () => {
    const whole = requestBytes(fitSeedPageRequest(seed, rule, related));
    const { value, leftOut } = await under(whole - 300, () => fitSeedPageRequest(seed, rule, related));
    expect(requestBytes(value)).toBeLessThanOrEqual(whole - 300);
    expect(value.system).toContain("long page 1\n");
    expect(value.system).toContain("short page");
    expect(leftOut).toEqual([{ prompt: "seed-page", name: "overview", part: "related-page", from: "long", bytes: expect.any(Number) }]);
  });

  it("is within every limit, or refused with a size that works", async () => {
    await sweep("seed-page", () => fitSeedPageRequest(seed, rule, related));
  });
});

describe("the last check before a request leaves", () => {
  it("counts bytes, every message and the tool", async () => {
    const request = { system: "漢", messages: [{ content: "字" }], tools: [{ name: "t" }] };
    expect(requestBytes(request)).toBe(3 + 3 + 12);
    await under(NO_LIMIT, () => assertRequestFits(request, "chat"));
    await under(18, () => assertRequestFits(request, "chat"));
    await expect(under(17, () => assertRequestFits(request, "chat"))).rejects.toThrow("maxPromptBytes is 17");
  });
});
