/**
 * Replace single frontmatter fields of a page and leave every other byte as it
 * is: a person's own fields, comments, quoting and line ends. Writing the whole
 * block again from its parsed values would lose or change them.
 */

import { isDeepStrictEqual } from "node:util";
import yaml from "js-yaml";
import { buildFrontmatter, parseFrontmatterStatus } from "./markdown.js";

/** A frontmatter block: its opening line, its fields and the closing line, with the line end it uses. */
const BLOCK = /^(---(\r?\n))([\s\S]*?)(\r?\n---)(?=\r?\n|$)/;

/** Whether `line` belongs to the top-level field above it: indented, blank, or an item of a list that is not indented. */
const continuesField = (line: string): boolean => /^(?:\s|-(?:\s|$)|$)/.test(line);

/** A field whose value is block or quoted text, in which a line that looks like a comment is part of the text. */
const HOLDS_TEXT = /^[^:]*:\s+[|>"']/;

/** The line after the field that starts at `start`; blank lines and comments behind its value are not part of it. */
function endOfField(lines: readonly string[], start: number): number {
  let end = start + 1;
  while (end < lines.length && continuesField(lines[end]!)) end += 1;
  const behindValue = HOLDS_TEXT.test(lines[start]!) ? /^\s*$/ : /^\s*(?:#|$)/;
  while (end > start + 1 && behindValue.test(lines[end - 1]!)) end -= 1;
  return end;
}

/** `lines` with the top-level field `key` replaced where it stands, or added at the end. */
function withField(lines: readonly string[], key: string, value: unknown): string[] {
  const field = yaml.dump({ [key]: value }, { lineWidth: -1, quotingType: '"' }).trimEnd().split("\n");
  const name = new RegExp(`^(["']?)${key}\\1\\s*:`);
  const start = lines.findIndex((line) => name.test(line));
  if (start === -1) return [...lines, ...field];
  return [...lines.slice(0, start), ...field, ...lines.slice(endOfField(lines, start))];
}

/**
 * `content` with `fields` set in its frontmatter; `undefined` when it has no
 * readable frontmatter. A field that has its value already is left as it is. A
 * block that cannot be changed field by field (a flow mapping) is written again
 * as a whole.
 */
export function withFrontmatterFields(content: string, fields: Readonly<Record<string, unknown>>): string | undefined {
  const { meta, body, hasFrontmatterBlock, malformedFrontmatter } = parseFrontmatterStatus(content);
  if (!hasFrontmatterBlock || malformedFrontmatter) return undefined;
  const wanted = { ...meta, ...fields };
  const changed = Object.entries(fields).filter(([key, value]) => !isDeepStrictEqual(meta[key], value));
  const edited = content.replace(BLOCK, (_block, open: string, end: string, block: string, close: string) => {
    const lines = changed.reduce((rest, [key, value]) => withField(rest, key, value), block.split(/\r?\n/));
    return `${open}${lines.join(end)}${close}`;
  });
  const result = parseFrontmatterStatus(edited);
  const isExact = !result.malformedFrontmatter && result.body === body && isDeepStrictEqual(result.meta, wanted);
  return isExact ? edited : `${buildFrontmatter(wanted)}\n${body}`;
}
