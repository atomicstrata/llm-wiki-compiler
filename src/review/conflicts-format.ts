/**
 * Terminal text for {@link ReviewConflicts}. The values this section adds (slugs,
 * reasons, claim text and excerpts) come from a proposal or from source files, so
 * each is escaped for the terminal before printing, and excerpts and claim text
 * are bounded with the cut stated. Other parts of the command are printed as
 * before. It never says which claim is right.
 */
import { MAX_CLAIM_CHARACTERS, MAX_EXCERPT_CHARACTERS, type ConflictClaim, type ConflictSide, type ConflictSpan, type DisputedPage, type ReviewConflicts } from "./conflicts.js";

/** Controls, line separators, bidi and other format characters, and lone surrogates. */
const UNSAFE_CHARACTER = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Cf}\p{Cs}]/u;
/** Joiners that ordinary emoji sequences and Arabic or Indic shaping need; they stay readable. */
const SHAPING_JOINERS = new Set(["\u200c", "\u200d"]);

/** A fixed-width escape for one code point, `\\uXXXX` or `\\u{XXXXX}` beyond the basic plane. */
function escapeCodePoint(character: string): string {
  const point = character.codePointAt(0)!;
  const hex = point.toString(16).padStart(4, "0");
  return point > 0xffff ? `\\u{${hex}}` : `\\u${hex}`;
}

/**
 * Escape what could alter or forge terminal output. Iterates by code point so a format
 * character outside the basic plane is one whole escape; zero-width joiners stay.
 */
export function safeText(value: string): string {
  return Array.from(value, character =>
    UNSAFE_CHARACTER.test(character) && !SHAPING_JOINERS.has(character) ? escapeCodePoint(character) : character).join("");
}

/** Plain-language freshness; "unrecorded" must never read as verified. */
const STATUS_LABEL: Record<ConflictSpan["status"], string> = {
  "matches-generation": "source matches the hash recorded with this proposal",
  unrecorded: "no compile-time hash recorded: current text shown, NOT verified against what the page was generated from",
  changed: "source changed since it was compiled",
  unavailable: "source missing or unreadable",
};

/** A live page's labels: no span is verified, and a mismatch is about the project's last compile, not the page. */
const LIVE_STATUS_LABEL: Record<ConflictSpan["status"], string> = {
  ...STATUS_LABEL,
  unrecorded: "current text of the source, NOT verified against what the page was generated from",
  changed: "source changed",
};

/** `file:start-end`, the form a page cites. */
function spanLabel(span: ConflictSpan): string {
  const range = span.lineStart === undefined ? "" : `:${span.lineStart}-${span.lineEnd}`;
  return safeText(`${span.file}${range}`);
}

/** Numbered excerpt lines so the reviewer can match them to the cited range. */
function excerptLines(span: ConflictSpan): string[] {
  const first = span.lineStart ?? 1;
  const lines = (span.excerpt ?? "").split("\n").map((line, index) => `          ${first + index}  ${safeText(line)}`);
  return span.excerptTruncated ? [...lines, `          … excerpt cut at ${MAX_EXCERPT_CHARACTERS} characters`] : lines;
}

/** One cited span: its label and status, then the exact text or the reason there is none. */
function spanLines(span: ConflictSpan, index: number, live: boolean): string[] {
  const head = `      [${index + 1}] ${spanLabel(span)} — ${(live ? LIVE_STATUS_LABEL : STATUS_LABEL)[span.status]}`;
  if (span.excerpt !== undefined) return [head, ...excerptLines(span)];
  return [head, `          no excerpt: ${safeText(span.reason ?? "unavailable")}`];
}

/** One cited paragraph with its spans. */
function claimLines(claim: ConflictClaim, live: boolean): string[] {
  const cut = claim.textTruncated ? ` … (claim text cut at ${MAX_CLAIM_CHARACTERS} characters)` : "";
  return [`    ¶${claim.paragraph}: ${safeText(claim.text)}${cut}`, ...claim.spans.flatMap((span, index) => spanLines(span, index, live))];
}

/** A side's cited paragraphs, saying how many were left out and that the disputed one is unknown. */
function sideLines(title: string, side: ConflictSide): string[] {
  if (side.evidenceError) return [`  ${title}`, `    evidence could not be read: ${safeText(side.evidenceError)}`];
  if (side.claims.length === 0) return [`  ${title}`, "    no cited paragraphs to show"];
  const hashes = side.hashesUnavailable ? [`    compile-time hashes unavailable (${safeText(side.hashesUnavailable)}); sources cannot be checked against what the page was generated from`] : [];
  const left = side.omitted > 0 ? `; ${side.omitted} more cited paragraph(s) not shown` : "";
  return [`  ${title} — llmwiki does not know which one is disputed${left}`, ...hashes, ...side.claims.flatMap(claim => claimLines(claim, side.live === true))];
}

/** What the proposal named, and what that slug is now. */
function disputeHead(page: DisputedPage): string {
  const slug = safeText(page.slug);
  if (page.orphaned) return `Page ${slug} is on disk but orphaned (not part of the current wiki), and is named as disputed by this proposal.`;
  if (page.kind === "replaces") return `Live page ${slug} is the page this approval would replace, and is disputed by this proposal.`;
  if (page.kind === "live") return `Live page ${slug} is disputed by this proposal. It stays live unless you change it.`;
  if (page.kind === "pending") return `Named page ${slug} is itself a pending proposal (${safeText(page.pendingId ?? "")}), not a live page.`;
  if (page.kind === "unreadable") return `Named page ${slug} could not be checked: ${safeText(page.unreadableReason ?? "unreadable")}. It may exist.`;
  return `Named page ${slug}: no live page or pending proposal has this slug.`;
}

/** One disputed page: heading, the declared reason, then its cited paragraphs when it is live. */
function disputeLines(page: DisputedPage): string[] {
  const reason = page.reason ? [`  Declared reason (unverified): ${safeText(page.reason)}`] : [];
  const side = page.side ? sideLines(`Cited paragraphs of ${safeText(page.slug)}`, page.side) : [];
  return ["", `  ${disputeHead(page)}`, ...reason, ...side];
}

/** The whole section for `review show`. An external body is not described: its frontmatter is untrusted text. */
export function formatReviewConflicts(conflicts: ReviewConflicts): string[] {
  if (conflicts.kind === "external-body") {
    return ["Conflicts with other knowledge",
      `  This proposal's body came from external content and names ${conflicts.named} conflicting page(s). That is untrusted text, not a finding by llmwiki: nothing was resolved or shown.`];
  }
  return ["Conflicts with other knowledge",
    "  This proposal declares these conflicts; llmwiki has not checked which claim is correct, and changed no page.",
    "  Only declared conflicts appear here: no section does not mean no conflict.", "",
    ...sideLines("Cited paragraphs of this proposal", conflicts.proposal),
    ...conflicts.disputes.flatMap(disputeLines)];
}
