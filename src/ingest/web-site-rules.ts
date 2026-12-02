/**
 * Narrow, recognized-page rules that keep content Readability's article
 * selection discards. Each rule is guarded by host, path and container shape
 * and only reads the already fetched page; none fetches, follows links or
 * applies to unrecognized pages.
 *
 * - Hugging Face repository tree pages (`/{owner}/{repo}/tree/{rev}[/dir]`,
 *   optionally under `datasets/` or `spaces/`). The file inventory is a
 *   server-rendered list of rows; Readability treats it as link-dense
 *   navigation and returned an unrelated usage widget instead. The rule
 *   renders the inventory (names, file/folder, visible size, last-commit text
 *   and date) as a table labelled as a listing; file contents are not
 *   retrieved.
 * - Reference sections. Bibliographies and resource lists sit beside the
 *   article body and were dropped (Stanford Encyclopedia of Philosophy). DPUB
 *   `role="doc-bibliography"` containers anywhere, and the SEP entry sections
 *   `#bibliography`, `#other-internet-resources` and `#related-entries` inside
 *   `#aueditable`, are captured before Readability runs and appended to the
 *   article when it lacks them.
 */

import type { ReadableHtml } from "./web-markdown.js";

/** Repository tree paths: optional repo kind, owner/name, revision, optional directory. */
const HF_TREE_PATH = /^\/((?:datasets\/|spaces\/)?[^/]+\/[^/]+)\/tree\/([^/]+)(\/.*)?$/;

/** SEP entry reference sections retained when Readability drops them. */
const SEP_REFERENCE_SECTION_IDS = ["bibliography", "other-internet-resources", "related-entries"];

/** Characters of a section's text used to test whether the article already contains it. */
const PRESENCE_SAMPLE_CHARS = 80;

/** One row of a repository file listing. */
interface ListingEntry {
  name: string;
  url: string;
  kind: "file" | "folder";
  size: string;
  lastCommit: string;
  date: string;
}

/** Escape a value for a GFM table cell. */
function cell(value: string): string {
  return value.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
}

/** Escape a path regular-expression fragment taken from a URL. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Escape text for use inside Markdown link brackets `[…]`. */
function linkText(text: string): string {
  return text.replace(/[\\[\]]/g, (char) => `\\${char}`);
}

/**
 * Make a URL safe as a Markdown link destination `(…)` inside a pipe table
 * without changing what it points to (percent-encoding is equivalent in URLs).
 */
function linkDestination(url: string): string {
  return url.replace(/[()\s<>|]/g, (char) => encodeURIComponent(char));
}

/**
 * Read one listing row, or null when it has no entry link for this repository
 * revision. Only links on the page's own origin count, so an absolute URL on
 * another host with a look-alike path is ignored.
 */
function listingEntry(row: Element, entryPath: RegExp, repo: string, origin: string): ListingEntry | null {
  const anchors = Array.from(row.querySelectorAll("a")).filter((anchor) => anchor.origin === origin);
  const entry = anchors.find((anchor) => entryPath.test(anchor.pathname));
  if (!entry) return null;
  return {
    name: trimmedText(entry),
    url: entry.href,
    kind: entry.pathname.match(entryPath)?.[1] === "tree" ? "folder" : "file",
    size: trimmedText(anchors.find((anchor) => anchor.pathname.startsWith(`/${repo}/resolve/`))),
    lastCommit: trimmedText(anchors.find(isCommitMessageLink)),
    date: row.querySelector("time")?.getAttribute("datetime") ?? "",
  };
}

/** Trimmed visible text of an element, or "" when there is none. */
function trimmedText(element: Element | undefined): string {
  return (element?.textContent ?? "").trim();
}

/** A row's commit-message link (the commit link that is not the date link). */
function isCommitMessageLink(anchor: HTMLAnchorElement): boolean {
  return anchor.pathname.includes("/commit/") && !anchor.querySelector("time");
}

/** The list on the page with the most rows naming this repository revision's entries. */
function largestListing(document: Document, entryPath: RegExp, repo: string, origin: string): ListingEntry[] {
  let best: ListingEntry[] = [];
  for (const list of Array.from(document.querySelectorAll("ul, ol"))) {
    const rows = Array.from(list.children).filter((child) => child.tagName === "LI");
    const entries = rows.map((row) => listingEntry(row, entryPath, repo, origin)).filter((entry) => entry !== null);
    if (entries.length > best.length) best = entries;
  }
  return best;
}

/**
 * Render a Hugging Face repository tree page's file inventory, or return null
 * when the page is not such a tree page or has no inventory rows.
 */
export function extractHuggingFaceTreeListing(document: Document, url: string): ReadableHtml | null {
  const { hostname, pathname, origin } = new URL(url);
  const match = hostname === "huggingface.co" ? pathname.match(HF_TREE_PATH) : null;
  if (!match) return null;
  const [, repo, revision, directory = ""] = match;
  const entryPath = new RegExp(`^/${escapeRegExp(repo)}/(blob|tree)/${escapeRegExp(revision)}/`);
  const entries = largestListing(document, entryPath, repo, origin);
  if (entries.length === 0) return null;
  const rows = entries.map((e) =>
    `| [${cell(linkText(e.name))}](${linkDestination(e.url)}) | ${e.kind} | ${cell(e.size)} | ${cell(e.lastCommit)} | ${cell(e.date)} |`);
  const markdown = [
    `## Files in ${repo} at ${revision}${directory}`,
    "",
    "_Repository file listing read from this page's file table; file contents were not retrieved._",
    "",
    "| Name | Type | Size | Last commit | Date |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
  return { title: document.title.trim() || `${repo} at ${revision}`, markdown };
}

/** Reference containers this page is recognized to have, captured as HTML before Readability. */
export function captureReferenceSections(document: Document, url: string): string[] {
  const { hostname, pathname } = new URL(url);
  const sections = Array.from(document.querySelectorAll('[role="doc-bibliography"]'));
  if (hostname === "plato.stanford.edu" && pathname.startsWith("/entries/")) {
    for (const id of SEP_REFERENCE_SECTION_IDS) {
      const section = document.querySelector(`#aueditable > #${id}`);
      if (section && !sections.includes(section)) sections.push(section);
    }
  }
  return sections.map((section) => absolutizedHtml(section, url));
}

/** Resolve a URL attribute against the page URL; an unparseable value is kept as written. */
function resolveAttribute(value: string, baseUrl: string): string {
  try {
    return new URL(value, baseUrl).href;
  } catch {
    // Permitted: a malformed href/src cannot be resolved; keeping it verbatim loses nothing.
    return value;
  }
}

/**
 * A copy of an element's HTML with link and image URLs made absolute against
 * the page URL, as Readability does for the article it returns.
 */
function absolutizedHtml(element: Element, baseUrl: string): string {
  const copy = element.cloneNode(true) as Element;
  for (const [selector, attribute] of [["a[href]", "href"], ["img[src]", "src"]] as const) {
    for (const node of Array.from(copy.querySelectorAll(selector))) {
      node.setAttribute(attribute, resolveAttribute(node.getAttribute(attribute) ?? "", baseUrl));
    }
  }
  return copy.outerHTML;
}

/** Append captured reference sections that the extracted article does not already contain. */
export function appendMissingReferenceSections(articleHtml: string, articleText: string, sectionsHtml: string[], document: Document): string {
  const normalizedArticle = articleText.replace(/\s+/g, " ");
  const missing = sectionsHtml.filter((html) => {
    const holder = document.createElement("div");
    holder.innerHTML = html;
    const sample = (holder.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, PRESENCE_SAMPLE_CHARS);
    return sample.length > 0 && !normalizedArticle.includes(sample);
  });
  return missing.length === 0 ? articleHtml : `${articleHtml}\n${missing.join("\n")}`;
}
