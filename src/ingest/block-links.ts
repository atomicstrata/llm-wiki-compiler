/**
 * Links that wrap whole blocks (card links), as a Turndown rule for web-markdown.ts. Adapted from the
 * historical retrieval converter (post-markdown.ts), which is not part of this tree.
 *
 * Observed in the 2026-10-26 baseline: a card is one `<a href>` around
 * block elements (a title div or heading, a description paragraph, a meta line). Turndown's default
 * link rule writes `[` + the blocks, separated by blank lines + `](url)`, which no Markdown parser
 * reads as a link: the text survived but every card link was lost.
 *
 * An anchor with an href that holds a card block (div, paragraph, heading or other sectioning
 * block) is instead written as its own converted blocks, in source order, with the first block that
 * shows text as the link text: a heading stays a heading (`#### [Low](url)`), icon-only image blocks
 * before it stay as they are, and the remaining blocks follow unchanged (a card of images only links
 * its first image). An anchor that holds structured payloads
 * (code, a table, a list, a quotation) is left to the default rule, so no code, list or table is
 * flattened to manufacture a link. Inline links, image links and code links are untouched (they hold
 * no block). The destination is written like Turndown's default inline link: parentheses escaped,
 * the title attribute kept.
 */

import type TurndownService from "turndown";

/** Blocks a card link wraps. */
const CARD_BLOCKS = "address, article, aside, div, figure, footer, h1, h2, h3, h4, h5, h6, header, p, section";
/** Structured payloads that are never rewritten into link text. */
const STRUCTURED = "pre, table, ul, ol, dl, blockquote";

/** Truthiness, not `null`: Turndown's own DOM (domino) answers an unmatched `querySelector` with `undefined`. */
const isBlockLink = (node: HTMLElement): boolean =>
  node.nodeName === "A" && Boolean(node.getAttribute("href")) && Boolean(node.querySelector(CARD_BLOCKS)) && !node.querySelector(STRUCTURED);

/** A Markdown link destination as Turndown's default inline link writes it. */
function destination(href: string, title: string | null): string {
  const target = href.replace(/([()])/g, "\\$1");
  return title ? `${target} "${title.replace(/"/g, '\\"')}"` : target;
}

/** Whether a converted block shows text besides images (an icon-only block is not the card's text). */
const hasText = (block: string): boolean => block.replace(/!\[[^\]]*\]\([^)]*\)/g, "").trim() !== "";

/** The converted blocks of a card link with the first text block's text as the link text (see the file comment). */
function linkFirstBlock(content: string, href: string, title: string | null): string {
  const blocks = content.split(/\n\s*\n/).map((block) => block.trim()).filter(Boolean);
  if (blocks.length === 0) return "";
  const at = Math.max(0, blocks.findIndex(hasText));
  const heading = blocks[at].match(/^(#{1,6} )([\s\S]*)$/);
  blocks[at] = heading ? `${heading[1]}[${heading[2]}](${destination(href, title)})` : `[${blocks[at]}](${destination(href, title)})`;
  return `\n\n${blocks.join("\n\n")}\n\n`;
}

/** Add the card-link rule to a Turndown service (before its default link rule applies). */
export function addBlockLinkRule(service: TurndownService): void {
  service.addRule("blockLink", {
    filter: (node) => isBlockLink(node as HTMLElement),
    replacement: (content, node) => {
      const element = node as HTMLElement;
      return linkFirstBlock(content, element.getAttribute("href") ?? "", element.getAttribute("title"));
    },
  });
}
