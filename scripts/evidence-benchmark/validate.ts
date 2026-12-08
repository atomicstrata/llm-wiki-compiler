/**
 * Strict validation of the versioned benchmark and answers inputs.
 *
 * Fails loudly on a wrong schema version, malformed cases, duplicate ids or a
 * duplicate answer for one case/arm, so a typo cannot silently turn into an
 * "unknown" measurement.
 */
import { ARMS } from "./types.js";
import type { AnswersInput, BenchmarkInput } from "./types.js";

const SCORES = [0, 0.5, 1];
const SOURCES = ["authored", "judge"];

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
    if (!("evidence" in c)) fail(`case ${c.id}: evidence is required (null for none)`);
    checkEvidence(c.id, c.evidence);
  }
  return raw as unknown as BenchmarkInput;
}

export function validateAnswers(raw: unknown): AnswersInput {
  if (!isRecord(raw) || raw.schemaVersion !== 1) fail("answers schemaVersion must be 1");
  if (!isRecord(raw.receipt) || !Array.isArray(raw.answers)) fail("answers need receipt and answers");
  const seen = new Set<string>();
  for (const row of raw.answers as unknown[]) {
    const ok = isRecord(row) && typeof row.caseId === "string" && (ARMS as readonly string[]).includes(row.arm as string)
      && SCORES.includes(row.score as number) && SOURCES.includes(row.source as string);
    if (!ok) fail("answer rows need caseId, arm, score in {0,0.5,1}, source authored|judge");
    const key = `${(row as Record<string, unknown>).caseId}|${(row as Record<string, unknown>).arm}`;
    if (seen.has(key)) fail(`duplicate answer for ${key}`);
    seen.add(key);
  }
  return raw as unknown as AnswersInput;
}
