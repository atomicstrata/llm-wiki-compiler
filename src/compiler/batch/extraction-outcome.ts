/**
 * @file src/compiler/batch/extraction-outcome.ts
 * @description The one rule a batch compile reads an extraction row by: an
 * extraction that yielded no concepts FAILED and is retried by the next run,
 * exactly as the classic compile treats it (`freezeFailedExtractions`).
 *
 * The classic compile also accepts an explicit empty answer under
 * `--no-pages-limit`, which withdraws a source's earlier concepts. A batch
 * compile does not implement that empty-result outcome, so it refuses the
 * option before any effect (`./driver.ts`) and never records such a row.
 */

/**
 * Whether an extraction row FAILED: it carries no concepts. A source whose every
 * concept names an attested authored page (`authoredOnly`) extracted successfully
 * and compiles nothing, as the classic compile records it, so it is not retried.
 */
export function isFailedExtraction(row: { readonly concepts: readonly unknown[]; readonly authoredOnly?: true }): boolean {
  return row.concepts.length === 0 && row.authoredOnly !== true;
}
