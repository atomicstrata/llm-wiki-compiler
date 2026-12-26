/**
 * MCP tests for the `get_context_pack` partial-match fallback.
 *
 * The tool must return the same fallback pack as `buildContextPack()` and the
 * same honesty signals: a partial-match warning, a score below a strict hit,
 * and a suggested action naming the `includeSources` argument.
 */

import { describe, it, expect } from "bun:test";
import { buildContextPack } from "../src/context/build.js";
import { buildServer, callTool } from "./fixtures/mcp-test-server.js";
import { useMcpRoot } from "./fixtures/mcp-test-env.js";
import { QUESTIONS, UNRELATED_CONTROLS, seedPartialMatchWiki } from "./fixtures/partial-match-wiki.js";

const rootHandle = useMcpRoot("llmwiki-mcp-partial");

type Pack = {
  primary: Array<{ id: string; score: number }>;
  warnings: Array<{ code: string }>;
  suggestedActions: Array<{ command: string | null; reason: string }>;
};

async function callPack(prompt: string, args: Record<string, unknown> = {}): Promise<Pack> {
  const result = await callTool(buildServer(rootHandle.value), "get_context_pack", { prompt, ...args });
  return result.structuredContent?.result as Pack;
}

describe("get_context_pack partial-match fallback (MCP)", () => {
  it("returns the page for a plain question, flagged partial, below a strict score", async () => {
    await seedPartialMatchWiki(rootHandle.value);
    const pack = await callPack(QUESTIONS[0].question);
    expect(pack.primary[0].id).toBe(QUESTIONS[0].pageId);
    expect(pack.primary[0].score).toBeLessThan(0.3);
    expect(pack.warnings.map((w) => w.code)).toContain("partial-match");
  });

  it("matches buildContextPack() for the same prompt", async () => {
    await seedPartialMatchWiki(rootHandle.value);
    const pack = await callPack(QUESTIONS[1].question);
    const direct = await buildContextPack({ root: rootHandle.value, prompt: QUESTIONS[1].question });
    expect(pack).toEqual(JSON.parse(JSON.stringify(direct)));
  });

  it("keeps unrelated controls empty", async () => {
    await seedPartialMatchWiki(rootHandle.value);
    for (const question of UNRELATED_CONTROLS) {
      expect((await callPack(question)).primary).toEqual([]);
    }
  });

  it("names includeSources for MCP callers, and not once it is set", async () => {
    await seedPartialMatchWiki(rootHandle.value);
    const without = await callPack(QUESTIONS[0].question);
    expect(without.suggestedActions.some((a) => a.reason.includes("includeSources"))).toBe(true);
    const withSources = await callPack(QUESTIONS[0].question, { includeSources: true });
    expect(withSources.suggestedActions.some((a) => a.reason.includes("includeSources"))).toBe(false);
  });
});
