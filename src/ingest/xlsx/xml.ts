/**
 * @file src/ingest/xlsx/xml.ts
 * @description One streaming pass over an OOXML part.
 *
 * A worksheet can be tens of megabytes, so it is read as events, never as a
 * tree. The parser is namespace-aware: callers see local names, so a workbook
 * that writes `x:row` reads the same as one that writes `row`. A DOCTYPE is
 * refused outright, because no spreadsheet part needs one and it is the only
 * way to declare entities. The parser (already installed for jsdom) is loaded
 * on demand, so nothing else pays for it.
 */

import { PackageRefusal } from "../zip-directory.js";

/** Attributes of one element by local name. */
export type XmlAttributes = Readonly<Record<string, string>>;

/** An XML true/false attribute; space around the value does not count. */
export const isTrue = (value: string | undefined): boolean => value?.trim() === "1" || value?.trim() === "true";

/** What a caller listens for. Names are local names. */
export interface XmlHandlers {
  open?(name: string, attributes: XmlAttributes): void;
  text?(text: string): void;
  close?(name: string): void;
}

/** Decode a part: UTF-8 unless a byte-order mark says UTF-16. */
function decode(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  return new TextDecoder("utf-8").decode(bytes);
}

/**
 * Parse `bytes` as XML, calling `handlers` in document order.
 *
 * @param partName - The part's name in the package, for the refusal message.
 * @throws {PackageRefusal} For a DOCTYPE or XML that is not well formed.
 */
export async function readXmlPart(partName: string, bytes: Uint8Array, handlers: XmlHandlers): Promise<void> {
  const { SaxesParser } = await import("saxes");
  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", () => { throw new PackageRefusal(`${partName} declares a DOCTYPE, which a spreadsheet never needs`); });
  parser.on("error", (error) => { throw new PackageRefusal(`${partName} is not well-formed XML (${error.message})`); });
  parser.on("opentag", (tag) => {
    const attributes: Record<string, string> = {};
    for (const attribute of Object.values(tag.attributes)) {
      if (attribute.prefix === "" || !(attribute.local in attributes)) attributes[attribute.local] = attribute.value;
    }
    handlers.open?.(tag.local, attributes);
  });
  parser.on("text", (text) => handlers.text?.(text));
  parser.on("cdata", (text) => handlers.text?.(text));
  parser.on("closetag", (tag) => handlers.close?.(tag.local));
  parser.write(decode(bytes)).close();
}
