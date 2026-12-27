/**
 * Text decoding for fetched HTML bodies.
 *
 * A body that is valid UTF-8 is read as UTF-8 whatever its label says, because
 * text in another encoding almost never forms valid UTF-8. Any other body uses
 * the first usable declaration, in the HTML standard's order: byte-order mark,
 * `Content-Type` header, `<meta>` tag. Without one it is read as UTF-8 with
 * replacement characters, which the caller's binary check then judges.
 */

/** Byte-order marks that name an encoding on their own. */
const BYTE_ORDER_MARKS: readonly (readonly [encoding: string, bytes: readonly number[]])[] = [
  ["utf-8", [0xef, 0xbb, 0xbf]],
  ["utf-16be", [0xfe, 0xff]],
  ["utf-16le", [0xff, 0xfe]],
];

/** The `charset` parameter of a Content-Type value. */
const CHARSET_PARAMETER = /(?:^|[;\s])charset\s*=\s*["']?\s*([^\s"';]+)/i;

/** Bytes searched for a `<meta>` charset, the HTML standard's prescan window. */
const META_WINDOW_BYTES = 1024;

/**
 * A comment, or a start tag with its name and attributes. Comments and other
 * tags are matched so that a `<meta` inside them is skipped, not read.
 */
const COMMENT_OR_TAG = /<!--(?:-?>|[\s\S]*?(?:-->|$))|<([a-z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/gi;

/** One `name=value` attribute, its value double-quoted, single-quoted or bare. */
const ATTRIBUTE = /([^\s"'/>=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;

/** Decoder for an encoding label, or undefined when no known encoding has that name. */
function decoderFor(label: string | undefined): TextDecoder | undefined {
  if (label === undefined) return undefined;
  try {
    return new TextDecoder(label);
  } catch {
    // Permitted: RangeError only means the label names no known encoding.
    return undefined;
  }
}

/** Decoder named by the body's byte-order mark. */
function markDecoder(bytes: Uint8Array): TextDecoder | undefined {
  return decoderFor(BYTE_ORDER_MARKS.find(([, mark]) => mark.every((byte, index) => bytes[index] === byte))?.[0]);
}

/**
 * Decoder named by the Content-Type header. A bare `utf-16` is not usable here:
 * without a byte-order mark it leaves the byte order open, and the wrong guess
 * yields garbage that contains no replacement characters.
 */
function headerDecoder(contentTypeHeader: string | null): TextDecoder | undefined {
  const label = contentTypeHeader?.match(CHARSET_PARAMETER)?.[1];
  const decoder = decoderFor(label);
  return decoder?.encoding.startsWith("utf-16") && !/^utf-16(le|be)$/i.test(label ?? "") ? undefined : decoder;
}

/** The encoding label a `<meta>` tag's attributes declare, directly or as a Content-Type value. */
function metaLabel(attributeText: string): string | undefined {
  const attributes = new Map(
    Array.from(attributeText.matchAll(ATTRIBUTE), ([, name, double, single, bare]) =>
      [name.toLowerCase(), double ?? single ?? bare] as const),
  );
  const isContentType = attributes.get("http-equiv")?.trim().toLowerCase() === "content-type";
  return attributes.get("charset") ?? (isContentType ? attributes.get("content")?.match(CHARSET_PARAMETER)?.[1] : undefined);
}

/**
 * Decoder named by the first `<meta>` tag with a usable charset. A tag that can
 * be read byte by byte is not in UTF-16, so a UTF-16 label there is wrong.
 */
function metaDecoder(bytes: Uint8Array): TextDecoder | undefined {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, META_WINDOW_BYTES));
  return Array.from(head.matchAll(COMMENT_OR_TAG))
    .filter(([, tagName]) => tagName?.toLowerCase() === "meta")
    .map(([, , attributeText]) => decoderFor(metaLabel(attributeText)))
    .find((decoder) => decoder !== undefined && !decoder.encoding.startsWith("utf-16"));
}

/**
 * Decode an HTML body to text; a leading byte-order mark is removed.
 *
 * @param bytes - The response body.
 * @param contentTypeHeader - The response's Content-Type header, parameters included.
 */
export function decodeHtmlText(bytes: Uint8Array, contentTypeHeader: string | null): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Permitted: TypeError only means the body is not valid UTF-8.
    const decoder = markDecoder(bytes) ?? headerDecoder(contentTypeHeader) ?? metaDecoder(bytes);
    return (decoder ?? new TextDecoder("utf-8")).decode(bytes);
  }
}
