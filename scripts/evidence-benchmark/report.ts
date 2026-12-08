/**
 * Plain-text rendering of a benchmark report: receipt, per-arm denominators
 * and scores, and every non-success case with the stage where it was lost.
 */
import type { BenchmarkReport } from "./run.js";
import type { ArmSummary } from "./score.js";

function pct(rate: { numerator: number; denominator: number; rate: number | null }): string {
  return rate.rate === null ? "n/a (0 measured)" : `${rate.numerator}/${rate.denominator} (${(rate.rate * 100).toFixed(0)}%)`;
}

function mean(summary: { graded: number; mean: number | null }): string {
  return summary.mean === null ? "n/a (0 graded)" : `${summary.mean.toFixed(2)} over ${summary.graded}`;
}

function armBlock(s: ArmSummary): string[] {
  return [
    `## ${s.arm} (${s.cases} cases)`,
    `  compile visibility : ${pct(s.compileVisible)}  [unknown ${s.excluded.compileUnknown}, not applicable ${s.excluded.compileNotApplicable} excluded]`,
    `  context delivered  : ${pct(s.contextDelivered)}  [not applicable ${s.excluded.deliveryNotApplicable}, unknown ${s.excluded.deliveryUnknown} excluded]`,
    `  evidence strength  : compile located ${s.evidenceStrength.compile.located} / text-only ${s.evidenceStrength.compile.textOnly}; delivered located ${s.evidenceStrength.delivered.located} / text-only ${s.evidenceStrength.delivered.textOnly}`,
    `  answer (memrank)   : ${mean(s.answers)}  [${s.excluded.answerMissing} ungraded excluded]`,
    `  budget estimate max: ${s.maxEstimatedTokens} tokens`,
    `  outcomes           : ${Object.entries(s.outcomes).map(([k, v]) => `${k}=${v}`).join(" ")}`,
  ];
}

export function formatReport(report: BenchmarkReport): string {
  const { receipt } = report;
  const lines = [
    `Evidence-survival benchmark: ${receipt.benchmark}`,
    `receipt: budget=${receipt.budgetTokens} tokens; ${receipt.retrieval}; corpus ${receipt.corpusDigest.slice(0, 12)}; inputs ${receipt.inputsDigest.slice(0, 12)}; answers=${receipt.answers.kind}; graded by memrank ${receipt.memrank?.memrankVersion ?? "not run"}; independent judge: none`,
    "",
  ];
  for (const summary of report.summaries) lines.push(...armBlock(summary), "");
  lines.push("## misses");
  for (const r of report.results.filter((x) => x.outcome !== "success")) {
    const reason = r.unresolvedReason ? ` (${r.unresolvedReason})` : "";
    lines.push(`  ${r.arm} / ${r.caseId}: ${r.outcome}${reason} compile=${r.compile} delivered=${r.delivered} answer=${r.answer ? r.answer.score : "unknown"}`);
  }
  return lines.join("\n");
}
