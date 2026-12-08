/**
 * @file src/commands/proof-sample.ts
 * @description The authored sample behind `llmwiki proof`: one short source
 * document and the already-compiled wiki a real compile would produce from it.
 *
 * The sample is shipped as code, not as loose files, so the packed package
 * carries exactly these bytes and nothing else. The company and its numbers
 * are invented. The wiki pages cite the source by line range so the proof can
 * check the same claim-level citations that `llmwiki context` and the MCP
 * `get_context_pack` tool return to agents.
 */

/** File name of the sample source under `sources/`. */
export const SAMPLE_SOURCE_FILE = "harbor-ledger-notes.md";

/** The sentence the proof must retrieve; it sits on line 4 of the source. */
export const SAMPLE_FACT = "Settled invoices are retained for 2191 days";

/** The source line that states {@link SAMPLE_FACT}; the cited range is exactly this line. */
export const SAMPLE_FACT_LINE = "Settled invoices are retained for 2191 days (six years) before the nightly sweep archives them.";

/** First and last source line of the range that supports {@link SAMPLE_FACT}. */
export const SAMPLE_FACT_LINES = { start: 4, end: 4 } as const;

/** The query the proof asks. Lexical search matches the query as a phrase, so it is a phrase the fact page contains. */
export const SAMPLE_PROMPT = "settled invoices";

/** Fixed timestamp so every generated sample is byte-identical. */
const SAMPLE_TIME = "2026-01-01T00:00:00.000Z";

const SOURCE_LINES = [
  "# Harbor Ledger operations notes",
  "",
  "The Harbor Ledger is the invoice archive of the fictional Marlow Freight company.",
  SAMPLE_FACT_LINE,
  "The sweep runs at 02:00 UTC and writes one archive manifest per run.",
  "Disputed invoices are never swept; they stay in the active tier until a reviewer closes the dispute.",
  "",
];

function page(title: string, summary: string, body: string): string {
  return [
    "---",
    `title: ${title}`,
    `summary: ${summary}`,
    "sources:",
    `  - ${SAMPLE_SOURCE_FILE}`,
    "kind: concept",
    `createdAt: '${SAMPLE_TIME}'`,
    `updatedAt: '${SAMPLE_TIME}'`,
    "---",
    "",
    body,
    "",
  ].join("\n");
}

/** Relative path (from the sample root) to each file, and its content. */
export function sampleFiles(): Record<string, string> {
  return {
    [`sources/${SAMPLE_SOURCE_FILE}`]: SOURCE_LINES.join("\n"),
    "wiki/concepts/invoice-retention.md": page(
      "Invoice Retention",
      "Settled invoices stay in the Harbor Ledger for 2191 days before the nightly sweep archives them.",
      [
        "# Invoice Retention",
        "",
        `${SAMPLE_FACT_LINE} ^[${SAMPLE_SOURCE_FILE}:${SAMPLE_FACT_LINES.start}-${SAMPLE_FACT_LINES.end}]`,
        "",
        "Disputed invoices are exempt and are covered in [[Dispute Handling]].",
      ].join("\n"),
    ),
    "wiki/concepts/dispute-handling.md": page(
      "Dispute Handling",
      "Disputed invoices are never swept and stay active until a reviewer closes the dispute.",
      [
        "# Dispute Handling",
        "",
        `Disputed invoices are never swept; they stay in the active tier until a reviewer closes the dispute. ^[${SAMPLE_SOURCE_FILE}:6-6]`,
        "",
        "Settled invoices follow [[Invoice Retention]].",
      ].join("\n"),
    ),
  };
}
