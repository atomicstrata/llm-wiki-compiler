/**
 * Which PDF pages a cited line range came from.
 *
 * Ingest saves a `-- 3 of 12 --` line after the text of each PDF page. The pages
 * are named only when the text was saved whole and has each of those lines once,
 * in order. A PDF whose own text contains such a line breaks the count, and then
 * nothing is said, because a wrong page is worse than none. Text that was cut off
 * could hide the real line behind a lookalike, so it is never used.
 */

const PAGE_END = /^-- (\d+) of (\d+) --$/;
const CUT_OFF = "truncated: true";
/** Ingest records a downloaded PDF as a web source, with the format in this block. */
const RETRIEVAL = "retrieval:";
const PDF_FORMAT = "  format: pdf";
const FRONTMATTER_FENCE = "---";

/** The index of the line that closes the frontmatter, or -1 when there is none. */
export function frontmatterEnd(lines) {
  return lines[0] === FRONTMATTER_FENCE ? lines.indexOf(FRONTMATTER_FENCE, 1) : -1;
}

/** Whether the source is a PDF, from its type or, for a download, from its `retrieval` block. */
function isPdf(frontmatter, sourceType) {
  if (sourceType === "pdf") return true;
  const block = frontmatter.indexOf(RETRIEVAL);
  if (block < 0) return false;
  const rest = frontmatter.slice(block + 1);
  return rest.slice(0, rest.findIndex((line) => !line.startsWith(" "))).includes(PDF_FORMAT);
}

/** The line index that ends each page, in order; undefined unless every page has its line exactly once. */
function pageEnds(lines, from) {
  const ends = [];
  let total;
  for (let index = from; index < lines.length; index++) {
    const match = PAGE_END.exec(lines[index]);
    if (!match) continue;
    total ??= Number(match[2]);
    if (Number(match[1]) !== ends.length + 1 || Number(match[2]) !== total) return undefined;
    ends.push(index);
  }
  return ends.length === total ? ends : undefined;
}

/**
 * Find the pages holding lines `start` to `end` (1-based) of a saved source.
 *
 * @param {string[]} lines - Every line of the saved source, with its frontmatter.
 * @param {string | undefined} sourceType - The source's recorded type.
 * @returns {{ first: number, last: number, total: number } | undefined}
 */
export function pdfPagesOf(lines, sourceType, start, end) {
  const bodyFrom = frontmatterEnd(lines) + 1;
  const frontmatter = lines.slice(0, bodyFrom);
  if (!isPdf(frontmatter, sourceType) || frontmatter.includes(CUT_OFF) || start <= bodyFrom) return undefined;
  const ends = pageEnds(lines, bodyFrom);
  if (!ends) return undefined;
  const pageOf = (line) => ends.filter((index) => index < line - 1).length + 1;
  const [first, last] = [pageOf(start), pageOf(end)];
  // Past the last page's marker there is no page to name.
  return last > ends.length ? undefined : { first, last, total: ends.length };
}
