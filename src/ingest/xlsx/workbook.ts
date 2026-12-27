/**
 * @file src/ingest/xlsx/workbook.ts
 * @description Opens an .xlsx package and reads everything its sheets share:
 * the sheet list, shared text, cell styles and the calendar.
 *
 * Parts are found by following relationships, as the format requires, never by
 * guessing file names. Only parts inside the package are ever read: a link to
 * another workbook or a web address is not followed, and macros are not opened.
 */

import path from "node:path";
import { PackageRefusal, readZipDirectory, readZipEntry, type ZipEntryInfo } from "../zip-directory.js";
import { formatCode } from "./number-format.js";
import { isTrue, readXmlPart, type XmlHandlers } from "./xml.js";

/** One sheet as the workbook lists it. */
export interface SheetEntry {
  name: string;
  /** Hidden or "very hidden" in the workbook. */
  hidden: boolean;
  /** The worksheet part, or undefined for a sheet that has no cells (a chart or macro sheet). */
  part?: string;
}

/** What every sheet needs to read its own cells. */
export interface Workbook {
  sheets: SheetEntry[];
  sharedStrings: string[];
  /** Format code of each cell style, by style index. */
  styleFormats: string[];
  uses1904: boolean;
  /** The workbook asks to be recalculated on opening, so its saved results may be old. */
  recalculatesOnOpen: boolean;
  /** Counts of content this reader does not read, by singular plain-language name. */
  unread: ReadonlyMap<string, number>;
  readPart(name: string, handlers: XmlHandlers): Promise<void>;
}

interface Relationship { id: string; type: string; target: string }

/** Content found by its place in the package and reported as left out. */
const UNREAD_PARTS: readonly (readonly [name: string, pattern: RegExp])[] = [
  ["chart", /^xl\/charts\/chart(?:ex)?\d*\.xml$/i],
  ["image", /^xl\/media\//i],
  ["sheet with cell comments", /^xl\/(?:comments\/)?(?:comments|threadedcomments\/threadedcomment)\d*\.xml$/i],
];

/** Part names differing only in case are the same part. */
const partKey = (name: string): string => name.toLowerCase();

/** The package's parts, read by name without regard to case (as part names are defined). */
class PackageParts {
  private readonly entries: ReadonlyMap<string, ZipEntryInfo>;

  constructor(private readonly bytes: Uint8Array) {
    this.entries = new Map(readZipDirectory(bytes).map((entry) => [partKey(entry.name), entry]));
  }

  has(name: string): boolean { return this.entries.has(partKey(name)); }

  async read(name: string, handlers: XmlHandlers): Promise<void> {
    const entry = this.entries.get(partKey(name));
    if (!entry) throw new PackageRefusal(`the workbook refers to ${name}, which is not in the file`);
    await readXmlPart(name, readZipEntry(this.bytes, entry, Math.max(1, entry.uncompressedSize)), handlers);
  }

  /** Relationships of `part` that stay inside the package, with targets as full part names. */
  async relationships(part: string): Promise<Relationship[]> {
    const { dir, base } = path.posix.parse(part);
    const relationshipPart = path.posix.join(dir, "_rels", `${base}.rels`);
    const found: Relationship[] = [];
    const ids = new Set<string>();
    if (!this.has(relationshipPart)) return found;
    await this.read(relationshipPart, {
      open: (name, { Id, Type, Target, TargetMode }) => {
        if (name !== "Relationship" || !Id) return;
        if (ids.has(Id)) throw new PackageRefusal(`two links share the id "${Id}" in ${relationshipPart}`);
        ids.add(Id);
        if (TargetMode === "External" || !Type || !Target) return;
        found.push({ id: Id, type: Type.slice(Type.lastIndexOf("/") + 1), target: path.posix.resolve("/", dir, Target).slice(1) });
      },
    });
    return found;
  }

  countUnread(): Map<string, number> {
    const names = [...this.entries.keys()];
    const counts = UNREAD_PARTS.map(([label, pattern]) => [label, names.filter((name) => pattern.test(name)).length] as const);
    return new Map(counts.filter(([, count]) => count > 0));
  }
}

/** Every shared string; rich text is joined and phonetic guides are skipped. */
async function readSharedStrings(parts: PackageParts, part: string | undefined): Promise<string[]> {
  const strings: string[] = [];
  let isText = false;
  let inPhonetic = false;
  if (part === undefined) return strings;
  await parts.read(part, {
    open: (name) => {
      if (name === "si") strings.push("");
      if (name === "rPh") inPhonetic = true;
      isText = name === "t" && !inPhonetic;
    },
    text: (text) => { if (isText) strings[strings.length - 1] += text; },
    close: (name) => {
      if (name === "rPh") inPhonetic = false;
      isText = false;
    },
  });
  return strings;
}

/** The format code of each cell style, in style order. */
async function readStyleFormats(parts: PackageParts, part: string | undefined): Promise<string[]> {
  const custom = new Map<number, string>();
  const ids: number[] = [];
  let inCellStyles = false;
  if (part === undefined) return [];
  await parts.read(part, {
    open: (name, attributes) => {
      if (name === "numFmt") custom.set(Number(attributes.numFmtId), attributes.formatCode ?? "");
      if (name === "cellXfs") inCellStyles = true;
      if (name === "xf" && inCellStyles) ids.push(Number(attributes.numFmtId ?? 0));
    },
    close: (name) => { if (name === "cellXfs") inCellStyles = false; },
  });
  return ids.map((id) => formatCode(id, custom));
}

/**
 * The part that holds a sheet's cells, or undefined for a chart or macro sheet.
 * A sheet that leads nowhere, or to another sheet's part, means a damaged file:
 * a hidden sheet's cells could otherwise be read through a visible one.
 * @param taken - Parts of the sheets before this one, in the form {@link PackageParts} looks them up.
 */
function cellsPart(name: string, related: Relationship[], id: string | undefined, taken: Set<string>): string | undefined {
  const link = related.find((relationship) => relationship.id === id);
  if (!link) throw new PackageRefusal(`sheet "${name}" is not linked to its cells`);
  const key = partKey(link.target);
  if (taken.has(key)) throw new PackageRefusal(`sheet "${name}" has the same cells part as another sheet`);
  taken.add(key);
  return link.type === "worksheet" ? link.target : undefined;
}

/** The sheet list and workbook-wide settings. */
async function readWorkbookPart(parts: PackageParts, part: string, related: Relationship[]) {
  const result = { sheets: [] as SheetEntry[], uses1904: false, recalculatesOnOpen: false };
  const taken = new Set<string>();
  await parts.read(part, {
    open: (name, attributes) => {
      if (name === "workbookPr") result.uses1904 = isTrue(attributes.date1904);
      if (name === "calcPr") result.recalculatesOnOpen = isTrue(attributes.fullCalcOnLoad);
      if (name !== "sheet") return;
      // Anything but "visible" hides it, so a value this reader does not know never shows a sheet.
      const isHidden = (attributes.state?.trim() ?? "visible") !== "visible";
      const sheetName = attributes.name ?? "";
      result.sheets.push({ name: sheetName, hidden: isHidden, part: cellsPart(sheetName, related, attributes.id, taken) });
    },
  });
  return result;
}

/**
 * Open the workbook in `bytes`.
 * @throws {PackageRefusal} When the package is damaged, encrypted, over a size limit, or not a workbook.
 */
export async function openWorkbook(bytes: Uint8Array): Promise<Workbook> {
  const parts = new PackageParts(bytes);
  const main = (await parts.relationships("")).find(({ type }) => type === "officeDocument")?.target;
  if (main === undefined) throw new PackageRefusal("the file is a ZIP archive but not an Office document");
  const related = await parts.relationships(main);
  const partOf = (type: string): string | undefined => related.find((relationship) => relationship.type === type)?.target;
  const settings = await readWorkbookPart(parts, main, related);
  if (settings.sheets.length === 0) throw new PackageRefusal("the file is an Office document but has no spreadsheet in it");
  return {
    ...settings,
    sharedStrings: await readSharedStrings(parts, partOf("sharedStrings")),
    styleFormats: await readStyleFormats(parts, partOf("styles")),
    unread: parts.countUnread(),
    readPart: (name, handlers) => parts.read(name, handlers),
  };
}
