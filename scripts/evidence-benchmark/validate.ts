/**
 * Strict validation of the versioned benchmark and answers inputs.
 *
 * Fails loudly on a wrong schema version, malformed cases, duplicate ids or a
 * duplicate answer for one case/arm, so a typo cannot silently turn into an
 * "unknown" measurement.
 */
import { ALL_ARMS } from "./types.js";
import type { AnswersInput, BenchmarkInput, EvidenceVariant } from "./types.js";


function fail(message: string): never {
  throw new Error(`Invalid benchmark input: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkLocations(caseId: string, locations: unknown): void {
  if (!Array.isArray(locations)) fail(`case ${caseId}: evidence.locations must be an array`);
  for (const loc of locations as unknown[]) {
    const ok = isRecord(loc) && typeof loc.file === "string" && Number.isInteger(loc.start) && Number.isInteger(loc.end)
      && (loc.start as number) >= 1 && (loc.end as number) >= (loc.start as number);
    if (!ok) fail(`case ${caseId}: each location needs file and 1-based start<=end`);
  }
}

function checkEvidence(caseId: string, evidence: unknown): void {
  if (evidence === null) return;
  if (!isRecord(evidence) || typeof evidence.text !== "string" || evidence.text.trim() === "") {
    fail(`case ${caseId}: evidence must be null or have non-empty text`);
  }
  checkLocations(caseId, (evidence as Record<string, unknown>).locations);
  if (((evidence as Record<string, unknown>).locations as unknown[]).length === 0) fail(`case ${caseId}: evidence needs at least one location`);
  for (const alt of ((evidence as Record<string, unknown>).alternatives ?? []) as unknown[]) checkEvidence(caseId, alt);
}

export function validateBenchmark(raw: unknown): BenchmarkInput {
  if (!isRecord(raw) || raw.schemaVersion !== 1) fail("schemaVersion must be 1");
  if (typeof raw.name !== "string" || !Array.isArray(raw.cases)) fail("name and cases are required");
  const ids = new Set<string>();
  for (const c of raw.cases as unknown[]) {
    if (!isRecord(c) || typeof c.id !== "string" || typeof c.category !== "string"
      || typeof c.question !== "string" || typeof c.query !== "string" || typeof c.answerGold !== "string") fail("each case needs id, category, question, answerGold");
    if (ids.has(c.id)) fail(`duplicate case id ${c.id}`);
    ids.add(c.id);
    if (c.answerRubric !== undefined && !(Array.isArray(c.answerRubric) && c.answerRubric.length > 0 && c.answerRubric.every((p) => typeof p === "string" && p.trim() !== ""))) {
      fail(`case ${c.id}: answerRubric must be a non-empty array of phrases`);
    }
    if (!("evidence" in c)) fail(`case ${c.id}: evidence is required (null for none)`);
    checkEvidence(c.id, c.evidence);
  }
  return raw as unknown as BenchmarkInput;
}

export function validateAnswers(raw: unknown): AnswersInput {
  if (!isRecord(raw) || raw.schemaVersion !== 1) fail("answers schemaVersion must be 1");
  if (!isRecord(raw.receipt) || !["authored-synthetic", "live-model"].includes(raw.receipt.kind as string) || !Array.isArray(raw.answers)) {
    fail("answers need an authored-synthetic or live-model receipt and answers");
  }
  const seen = new Set<string>();
  for (const row of raw.answers as unknown[]) {
    const ok = isRecord(row) && typeof row.caseId === "string" && (ALL_ARMS as readonly string[]).includes(row.arm as string)
      && typeof row.answer === "string" && row.answer.trim() !== "";
    if (!ok) fail("answer rows need caseId, arm and a non-empty answer string");
    const key = `${(row as Record<string, unknown>).caseId}|${(row as Record<string, unknown>).arm}`;
    if (seen.has(key)) fail(`duplicate answer for ${key}`);
    seen.add(key);
  }
  return raw as unknown as AnswersInput;
}

/**
 * Refuse gold spans that are wrong where the source can be checked: a location
 * past the end of a present source file, or a variant none of whose present
 * locations holds its text. A location whose source file is absent is allowed;
 * it is the deliberate missing-source case and is measured as unknown.
 */
export function checkGoldSpans(benchmark: BenchmarkInput, sources: Map<string, string>): void {
  for (const testCase of benchmark.cases) {
    if (!testCase.evidence) continue;
    const { alternatives = [], ...primary } = testCase.evidence;
    for (const variant of [primary, ...alternatives]) checkVariant(testCase.id, variant, sources);
  }
}

function sourceLines(sources: Map<string, string>, file: string): string[] {
  return sources.get(file)!.replace(/\n$/, "").split("\n");
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function checkVariant(caseId: string, variant: EvidenceVariant, sources: Map<string, string>): void {
  const present = variant.locations.filter((loc) => sources.has(loc.file));
  for (const loc of present) {
    if (loc.end > sourceLines(sources, loc.file).length) fail(`case ${caseId}: ${loc.file}:${loc.start}-${loc.end} is past the end of the file`);
  }
  const holdsText = present.some((loc) => collapse(sourceLines(sources, loc.file).slice(loc.start - 1, loc.end).join(" ")).includes(collapse(variant.text)));
  if (present.length > 0 && !holdsText) fail(`case ${caseId}: no expected location holds the evidence text`);
}
