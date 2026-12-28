/**
 * Text decoding for fetched HTML bodies.
 *
 * A body that is valid UTF-8 is read as UTF-8 whatever its label says, because
 * text in another encoding almost never forms valid UTF-8. The exception is
 * mostly ASCII text in UTF-16, which often does, with zero bytes in it. Any
 * other body uses the first usable declaration, in the HTML standard's order:
 * byte-order mark, `Content-Type` header, `<meta>` tag. Without one it is read as
 * UTF-8 with replacement characters, which the caller's binary check then judges.
 */

/** Byte-order marks that name an encoding on their own. */
const BYTE_ORDER_MARKS: readonly (readonly [encoding: string, bytes: readonly number[]])[] = [
  ["utf-8", [0xef, 0xbb, 0xbf]],
  ["utf-16be", [0xfe, 0xff]],
  ["utf-16le", [0xff, 0xfe]],
];

/**
 * The `charset` parameter of a Content-Type value, or another quoted value.
 * Quoted values are matched so that a `charset=` inside one is skipped, not read.
 */
const CHARSET_OR_QUOTED = /(?:^|[;\s])charset\s*=\s*(?:["']\s*)?([^\s"';]+)|"(?:\\[\s\S]|[^"\\])*(?:"|\\?$)/gi;

/** Bytes searched for a `<meta>` charset, the HTML standard's prescan window. */
const META_WINDOW_BYTES = 1024;

/**
 * A comment, an element that holds only text (up to its first end tag), or a
 * start tag with its name and attributes. The first two and other tags are
 * matched so that a `<meta` inside them is skipped, not read.
 */
const COMMENT_TEXT_OR_TAG =
  /<!--(?:-?>|[\s\S]*?(?:-->|$))|<(script|style|title|textarea)(?=[\s/>])(?:"[^"]*"|'[^']*'|[^"'>])*>[\s\S]*?(?:<\/\1(?=[\s/>])|$)|<([a-z][^\s/>]*)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^"'>])*)>/gi;

/** A Content-Type value of a format whose text always has tags, unlike plain text. */
const MARKUP_CONTENT_TYPE = /^\s*(?:text\/html|application\/xhtml\+xml|(?:text|application)\/xml)\s*(?:;|$)/i;

/** A tag found near the start of almost every HTML page. */
const ONE_BYTE_MARKUP = /<(?:!doctype|html|head|meta|title|body)[\s>]/i;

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

/** The label in the `charset` parameter of a Content-Type value. */
function charsetParameter(contentType: string | null | undefined): string | undefined {
  for (const [, label] of (contentType ?? "").matchAll(CHARSET_OR_QUOTED)) {
    if (label !== undefined) return label;
  }
  return undefined;
}

/** The start of the body, one character for each byte. */
function headOf(bytes: Uint8Array): string {
  return new TextDecoder("latin1").decode(bytes.subarray(0, META_WINDOW_BYTES));
}

/** Decoder named by the body's byte-order mark. */
function markDecoder(bytes: Uint8Array): TextDecoder | undefined {
  return decoderFor(BYTE_ORDER_MARKS.find(([, mark]) => mark.every((byte, index) => bytes[index] === byte))?.[0]);
}

/** Whether a label names UTF-16 with its byte order. A bare `utf-16` leaves the order open. */
function isOrderedUtf16(label: string | undefined): label is string {
  return /^utf-16(le|be)$/i.test(label ?? "");
}

/**
 * Whether the body is a page in an encoding that keeps ASCII in single bytes: it
 * starts with a tag that can be read byte by byte, and has no tag in UTF-16.
 */
function isOneBytePage(bytes: Uint8Array, utf16: TextDecoder): boolean {
  return ONE_BYTE_MARKUP.test(headOf(bytes)) && !utf16.decode(bytes).includes("<");
}

/**
 * Decoder named by the Content-Type header. A UTF-16 label is usable only with
 * its byte order, and not for a {@link isOneBytePage one-byte page}: decoding
 * that as UTF-16 yields garbage that can pass the caller's binary check. Plain
 * text is not judged this way: its UTF-16 bytes can spell a tag by chance.
 */
function headerDecoder(bytes: Uint8Array, contentTypeHeader: string | null): TextDecoder | undefined {
  const label = charsetParameter(contentTypeHeader);
  const decoder = decoderFor(label);
  if (!decoder?.encoding.startsWith("utf-16")) return decoder;
  if (!isOrderedUtf16(label)) return undefined;
  const isMislabelled = MARKUP_CONTENT_TYPE.test(contentTypeHeader ?? "") && isOneBytePage(bytes, decoder);
  return isMislabelled ? undefined : decoder;
}

/**
 * The body in the UTF-16 byte order its header names, if that makes it mostly
 * ASCII. In the wrong order, or in another encoding, a page is not.
 */
function asciiUtf16Text(bytes: Uint8Array, contentTypeHeader: string | null): string | undefined {
  const label = charsetParameter(contentTypeHeader);
  if (!isOrderedUtf16(label)) return undefined;
  const text = new TextDecoder(label).decode(bytes);
  const asciiLength = text.replace(/[^\x01-\x7f]/g, "").length;
  return asciiLength > text.length / 2 ? text : undefined;
}

/** The encoding label a `<meta>` tag's attributes declare, directly or as a Content-Type value. */
function metaLabel(attributeText: string): string | undefined {
  const attributes = new Map(
    Array.from(attributeText.matchAll(ATTRIBUTE), ([, name, double, single, bare]) =>
      [name.toLowerCase(), double ?? single ?? bare] as const),
  );
  const isContentType = attributes.get("http-equiv")?.trim().toLowerCase() === "content-type";
  return attributes.get("charset") ?? (isContentType ? charsetParameter(attributes.get("content")) : undefined);
}

/**
 * Decoder named by the first `<meta>` tag with a usable charset. A tag that can
 * be read byte by byte is not in UTF-16, so a UTF-16 label there is wrong.
 */
function metaDecoder(bytes: Uint8Array): TextDecoder | undefined {
  return Array.from(headOf(bytes).matchAll(COMMENT_TEXT_OR_TAG))
    .filter(([, , tagName]) => tagName?.toLowerCase() === "meta")
    .map(([, , , attributeText]) => decoderFor(metaLabel(attributeText)))
    .find((decoder) => decoder !== undefined && !decoder.encoding.startsWith("utf-16"));
}

/** The body as UTF-8 text, or undefined when it is not valid UTF-8. */
function validUtf8Text(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Permitted: TypeError only means the body is not valid UTF-8.
    return undefined;
  }
}

/**
 * Decode an HTML body to text; a leading byte-order mark is removed.
 *
 * @param bytes - The response body.
 * @param contentTypeHeader - The response's Content-Type header, parameters included.
 */
export function decodeHtmlText(bytes: Uint8Array, contentTypeHeader: string | null): string {
  const utf8 = validUtf8Text(bytes);
  if (utf8 !== undefined) return (utf8.includes("\0") && asciiUtf16Text(bytes, contentTypeHeader)) || utf8;
  const decoder = markDecoder(bytes) ?? headerDecoder(bytes, contentTypeHeader) ?? metaDecoder(bytes);
  return (decoder ?? new TextDecoder("utf-8")).decode(bytes);
}
