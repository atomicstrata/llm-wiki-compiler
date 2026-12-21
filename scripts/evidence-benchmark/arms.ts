/**
 * Context construction for each benchmark arm.
 *
 * `wiki-only` and `wiki-plus-source` call the production `buildContextPack`
 * (lexical ranking only; embeddings are disabled so the run is offline and
 * deterministic) and collect what survives its token-budget trimming.
 * `direct-source` is a deliberately simple lexical baseline over raw source
 * line windows, cut to the same token budget with the same estimator.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { buildContextPack } from "../../src/context/build.js";
import { estimateTokens } from "../../src/context/budget.js";
import { ENV_EMBEDDINGS, SOURCES_DIR } from "../../src/utils/constants.js";
import type { Corpus } from "./evidence.js";
import type { Arm, DeliveredContext } from "./types.js";

/** Lines per direct-source window; small so windows compete for budget on a small corpus. */
export const DIRECT_WINDOW_LINES = 3;
const MIN_TERM_LENGTH = 3;

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => []);
  return entries.filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort();
}

/** Read the fixture's wiki pages and source files. */
export async function loadCorpus(root: string): Promise<Corpus> {
  const sourcesDir = path.join(root, SOURCES_DIR);
  const sources = new Map<string, string>();
  for (const file of await listFiles(sourcesDir)) {
    sources.set(path.relative(sourcesDir, file), await readFile(file, "utf-8"));
  }
  const wikiPages = [];
  for (const file of await listFiles(path.join(root, "wiki"))) {
    if (file.endsWith(".md")) wikiPages.push({ path: path.relative(root, file), content: await readFile(file, "utf-8") });
  }
  return { wikiPages, sources };
}

/** Build the final context an agent would receive for `query` under one arm. */
export async function buildArmContext(arm: Arm, root: string, corpus: Corpus, query: string, budget: number): Promise<DeliveredContext> {
  if (arm === "direct-source") return directSourceContext(corpus, query, budget);
  if (arm === "whole-document") return wholeDocumentContext(corpus);
  return packContext(root, query, budget, arm === "wiki-plus-source");
}

async function packContext(root: string, prompt: string, budget: number, includeSources: boolean): Promise<DeliveredContext> {
  const previous = process.env[ENV_EMBEDDINGS];
  process.env[ENV_EMBEDDINGS] = "off";
  try {
    const pack = await buildContextPack({ root, prompt, budget, includeSources, omitRoot: true });
    return {
      texts: pack.primary.flatMap((p) => [p.summary, ...p.chunks.map((c) => c.text), ...(p.contentTiers ?? []).map((t) => t.content)]),
      windows: pack.primary.flatMap((p) => p.sourceWindows),
      budget: { ...pack.budget },
    };
  } finally {
    if (previous === undefined) delete process.env[ENV_EMBEDDINGS];
    else process.env[ENV_EMBEDDINGS] = previous;
  }
}

function terms(text: string): Set<string> {
  return new Set(text.toLowerCase().split(/[^a-z0-9$.%]+/).filter((t) => t.length >= MIN_TERM_LENGTH));
}

function directSourceContext(corpus: Corpus, query: string, budget: number): DeliveredContext {
  const questionTerms = terms(query);
  const scored = [...corpus.sources].flatMap(([file, content]) => sourceWindows(file, content))
    .map((window) => ({ window, score: [...terms(window.text)].filter((t) => questionTerms.has(t)).length }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.window.file.localeCompare(b.window.file) || a.window.start - b.window.start);
  const windows: DeliveredContext["windows"] = [];
  let tokens = 0;
  for (const { window } of scored) {
    const cost = estimateTokens(JSON.stringify(window));
    if (tokens + cost > budget) break;
    tokens += cost;
    windows.push(window);
  }
  const truncated = windows.length < scored.length;
  return { texts: [], windows, budget: { requestedTokens: budget, estimatedTokens: tokens, truncated, trimmedSections: truncated ? ["sourceWindows"] : [] } };
}

function sourceWindows(file: string, content: string): DeliveredContext["windows"] {
  const lines = content.split("\n");
  const windows = [];
  for (let start = 1; start <= lines.length; start += DIRECT_WINDOW_LINES) {
    const end = Math.min(start + DIRECT_WINDOW_LINES - 1, lines.length);
    windows.push({ file, start, end, text: lines.slice(start - 1, end).join("\n") });
  }
  return windows;
}

/** Every source file in full, one window per file. Uncapped by design: the reference for what a model does when selection cannot lose evidence. */
function wholeDocumentContext(corpus: Corpus): DeliveredContext {
  const windows = [...corpus.sources].sort(([a], [b]) => a.localeCompare(b))
    .map(([file, text]) => ({ file, start: 1, end: text.replace(/\n$/, "").split("\n").length, text }));
  const estimatedTokens = windows.reduce((sum, w) => sum + estimateTokens(w.text), 0);
  return { texts: [], windows, budget: { requestedTokens: estimatedTokens, estimatedTokens, truncated: false, trimmedSections: [] } };
}
