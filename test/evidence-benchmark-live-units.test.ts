/**
 * Unit tests for the live driver's pure pieces: extra synthesis span matching,
 * context rendering, the answer-model client against a stubbed fetch, and the
 * live receipt and arm lists. The end-to-end driver tests are in
 * evidence-benchmark-live.test.ts. No model is called.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { buildArmContext } from "../scripts/evidence-benchmark/arms.js";
import type { Corpus } from "../scripts/evidence-benchmark/evidence.js";
import { renderContext, spanDelivery } from "../scripts/evidence-benchmark/live-context.js";
import { askModel } from "../scripts/evidence-benchmark/live-model.js";
import { ARMS, ALL_ARMS } from "../scripts/evidence-benchmark/types.js";
import type { DeliveredContext } from "../scripts/evidence-benchmark/types.js";
import { validateAnswers } from "../scripts/evidence-benchmark/validate.js";

const SETTINGS = { model: "m", temperature: 0, reasoning_effort: "", max_completion_tokens: 10, timeoutMs: 5000 };
const BUDGET: DeliveredContext["budget"] = { requestedTokens: 1, estimatedTokens: 1, truncated: false, trimmedSections: [] };
const originalFetch = globalThis.fetch;

beforeEach(() => {
  process.env.OPENAI_BASE_URL = "http://stub/v1";
  process.env.OPENAI_API_KEY = "k";
});

afterEach(() => { globalThis.fetch = originalFetch; });

function stubReply(content: unknown, usage?: unknown): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }], usage }));
}

describe("extra synthesis spans", () => {
  const window = { file: "a.md", start: 3, end: 6, text: "grow 8 percent\nfrom 2025\nother line\nlast" };
  const context: DeliveredContext = { texts: [], windows: [window], budget: BUDGET };

  it("matches only in the span's own file and the lines it shares with the window", () => {
    const inLines = { file: "a.md", text: "grow 8 percent from 2025", start: 3, end: 4 };
    const wrongLines = { file: "a.md", text: "grow 8 percent", start: 5, end: 6 };
    const wrongFile = { file: "b.md", text: "grow 8 percent", start: 3, end: 3 };
    expect(spanDelivery(context, [inLines])).toBe("located");
    expect(spanDelivery(context, [wrongLines])).toBe("missing");
    expect(spanDelivery(context, [inLines, wrongFile])).toBe("missing");
    expect(spanDelivery(context, [])).toBe("located");
  });

  it("reports pack text as text-only, never located", () => {
    const span = { file: "a.md", text: "page claim", start: 1, end: 1 };
    expect(spanDelivery({ ...context, texts: ["the page claim here"] }, [span])).toBe("text-only");
  });

  it("renders pack text before labelled source windows", () => {
    expect(renderContext({ ...context, texts: ["page text", " "] })).toStartWith("page text\n\n[a.md:3-6]\ngrow 8 percent");
  });
});

describe("answer model client", () => {
  const call = () => askModel("s", "u", SETTINGS);

  it("records usage, omits an empty reasoning_effort and sets a finite deadline", async () => {
    let init: RequestInit = {};
    globalThis.fetch = (async (_url: string, i: RequestInit) => { init = i; return stubReply(" 42 ", { prompt_tokens: 7, completion_tokens: 2 }); }) as unknown as typeof fetch;
    expect(await call()).toMatchObject({ answer: "42", error: null, attempts: 1, inputTokens: 7, outputTokens: 2 });
    expect(String(init.body)).not.toContain("reasoning_effort");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("records a reply cut off at the completion limit as unknown, not as a complete answer", async () => {
    const cut = () => new Response(JSON.stringify({ choices: [{ message: { content: "partial ans" }, finish_reason: "length" }], usage: { prompt_tokens: 3, completion_tokens: 10 } }));
    globalThis.fetch = (async () => cut()) as unknown as typeof fetch;
    expect(await call()).toMatchObject({ answer: null, error: "truncated (finish_reason=length)", attempts: 1, inputTokens: 3, outputTokens: 10 });
    globalThis.fetch = (async () => new Response(JSON.stringify({ choices: [{ message: { content: "full" }, finish_reason: "stop" }] }))) as unknown as typeof fetch;
    expect((await call()).answer).toBe("full");
  });

  it("keeps missing usage null instead of zero", async () => {
    globalThis.fetch = (async () => stubReply("ok", { prompt_tokens: 7 })) as unknown as typeof fetch;
    expect(await call()).toMatchObject({ answer: "ok", inputTokens: 7, outputTokens: null });
    globalThis.fetch = (async () => stubReply("ok")) as unknown as typeof fetch;
    expect(await call()).toMatchObject({ inputTokens: null, outputTokens: null });
  });

  it("treats malformed, empty and rejected replies as unknown without retrying", async () => {
    const replies: Array<[Response, string]> = [
      [new Response("not json"), "malformed reply"], [new Response(JSON.stringify({})), "malformed reply"],
      [stubReply("   "), "empty answer"], [stubReply(null), "empty answer"], [new Response("no", { status: 400 }), "HTTP 400"],
    ];
    for (const [reply, error] of replies) {
      globalThis.fetch = (async () => reply.clone()) as unknown as typeof fetch;
      expect(await call()).toMatchObject({ answer: null, error, attempts: 1 });
    }
  });
});

describe("live receipt and arms", () => {
  it("accepts a live-model receipt and still rejects an unknown kind", () => {
    const rows = [{ caseId: "a", arm: "whole-document", answer: "x" }];
    expect(validateAnswers({ schemaVersion: 1, receipt: { kind: "live-model", note: "", model: "m", manifestDigest: "d" }, answers: rows }).answers).toHaveLength(1);
    expect(() => validateAnswers({ schemaVersion: 1, receipt: { kind: "other" }, answers: rows })).toThrow("receipt");
  });

  it("keeps whole-document out of the default offline arms and delivers each source in full", async () => {
    expect(ARMS).not.toContain("whole-document");
    expect(ALL_ARMS).toContain("whole-document");
    const corpus: Corpus = { wikiPages: [], sources: new Map([["a.md", "one\ntwo\n"], ["b.md", "three"]]) };
    const context = await buildArmContext("whole-document", "/unused", corpus, "ignored", 1);
    expect(context.windows.map((w) => [w.file, w.start, w.end])).toEqual([["a.md", 1, 2], ["b.md", 1, 1]]);
  });
});
