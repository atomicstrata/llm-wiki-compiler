/**
 * @file src/ingest/docling/document.ts
 * @description Writes Docling's JSON document as the page-marked text our own PDF
 * reader saves. The JSON is used, not Docling's Markdown, because only the JSON
 * says which page each part came from, and page citations depend on that.
 *
 * Page headers and footers are left out: Docling marks them apart from the text.
 * Text inside a picture is kept. A table with no text, as on a scanned page, is
 * named where it stands instead of vanishing.
 */

import { z } from "zod";

const refSchema = z.object({ $ref: z.string() });
const position = z.number().int().nonnegative();
const tableSchema = z.object({
  num_rows: position,
  num_cols: position,
  table_cells: z.array(z.object({
    text: z.string().default(""),
    /** The item that holds the cell's contents when they are more than plain text. */
    ref: refSchema.optional(),
    start_row_offset_idx: position, end_row_offset_idx: position, start_col_offset_idx: position, end_col_offset_idx: position,
  })).default([]),
});
/** The parts of a Docling item that are used; every other field is ignored. */
const itemSchema = z.object({
  label: z.string(),
  content_layer: z.string().default("body"),
  children: z.array(refSchema).default([]),
  /** Where it was printed: more than one place when a paragraph runs into the next column or page. */
  prov: z.array(z.object({ page_no: z.number().int().positive(), charspan: z.tuple([position, position]).default([0, 0]) })).default([]),
  text: z.string().default(""),
  orig: z.string().default(""),
  level: z.number().int().positive().default(1),
  marker: z.string().default(""),
  /** Present on every kind of table, a table of contents included. */
  data: tableSchema.optional(),
});
const itemsSchema = z.array(itemSchema).default([]);
const documentSchema = z.object({
  schema_name: z.literal("DoclingDocument"),
  pages: z.record(z.string().regex(/^\d+$/), z.unknown()),
  body: itemSchema,
  texts: itemsSchema, groups: itemsSchema, tables: itemsSchema, pictures: itemsSchema,
  key_value_items: itemsSchema, form_items: itemsSchema, field_regions: itemsSchema, field_items: itemsSchema,
});
type Table = z.infer<typeof tableSchema>;
type Item = z.infer<typeof itemSchema>;
type DoclingDocument = z.infer<typeof documentSchema>;

/** One written part of a page. */
interface Block { page: number; text: string; isListItem: boolean; isNotice: boolean }

/** A Docling document as saved text. */
export interface RenderedDocument {
  content: string;
  pages: number;
  /** False when no page had any text, as in a scanned document. */
  hasText: boolean;
}

const UNREADABLE_TABLE = "[A table on this page has no text to read.]";
/** Item labels Docling writes as Markdown headings, with the marks before their own level. */
const HEADING_LABELS: Readonly<Record<string, number>> = { title: 0, section_header: 1 };
const MAX_HEADING_LEVEL = 6;
/** A marker that Markdown itself writes as a numbered list. */
const NUMBERED_MARKER = /^\d+[.)]$/;
/** A printed bullet; any other marker, such as "[25]" or "(a)", is part of what the item says. */
const BULLET_MARKER = /^[^\p{L}\p{N}]*$/u;

/** Most places, and most characters with repeated cells counted each time, in all tables of a document. Real tables have hundreds of places. */
const MAX_TABLE_PLACES = 1_000_000;
const MAX_TABLE_CHARACTERS = 50_000_000;

/** Counts what tables will take before they are built, because a small file can declare an enormous one. */
class TableBudget {
  #places = 0;
  #characters = 0;

  /** @throws When all tables so far would pass a limit. */
  add(places: number, characters: number): void {
    this.#places += places;
    this.#characters += characters;
    if (this.#places > MAX_TABLE_PLACES || this.#characters > MAX_TABLE_CHARACTERS) throw new Error("its tables are too large");
  }
}

const oneLine = (text: string): string => text.trim().replace(/\s*\n\s*/g, " ");

/** How many places of the table a cell covers. @throws When it covers none, or lies outside. */
function placesOf(cell: Table["table_cells"][number], { num_rows, num_cols }: Table): number {
  const rows = cell.end_row_offset_idx - cell.start_row_offset_idx;
  const columns = cell.end_col_offset_idx - cell.start_col_offset_idx;
  const isInside = rows > 0 && cell.end_row_offset_idx <= num_rows && columns > 0 && cell.end_col_offset_idx <= num_cols;
  if (!isInside) throw new Error("a table value lies outside its table");
  return rows * columns;
}

/**
 * The texts of a table by row and column. A wide or tall cell is repeated in each
 * place it covers. Docling's own `grid` is not used: when two cells share a place
 * it keeps one of them, and a value would be lost.
 */
function gridOf(table: Table, budget: TableBudget): string[][] {
  // A row takes room even without columns.
  budget.add(table.num_rows * Math.max(1, table.num_cols), 0);
  const rows = Array.from({ length: table.num_rows }, () => Array.from({ length: table.num_cols }, () => ""));
  for (const cell of table.table_cells) {
    const text = oneLine(cell.text).replace(/\|/g, "\\|");
    if (text === "") continue;
    budget.add(0, text.length * placesOf(cell, table));
    for (const row of rows.slice(cell.start_row_offset_idx, cell.end_row_offset_idx)) {
      for (let column = cell.start_col_offset_idx; column < cell.end_col_offset_idx; column++) row[column] = row[column] ? `${row[column]} ${text}` : text;
    }
  }
  return rows;
}

/** A Markdown table, or undefined when no cell holds any text. */
function tableText(table: Table, budget: TableBudget): string | undefined {
  const rows = gridOf(table, budget);
  if (!rows.some((row) => row.some((text) => text !== ""))) return undefined;
  const line = (texts: string[]): string => `| ${texts.join(" | ")} |`;
  const [header, ...body] = rows;
  return [header!, header!.map(() => "---"), ...body].map(line).join("\n");
}

/** A list item with its own number or letter, or with a plain dash for a bullet. */
function listItemText({ marker }: Item, text: string): string {
  if (NUMBERED_MARKER.test(marker)) return `${marker} ${text}`;
  return BULLET_MARKER.test(marker) ? `- ${text}` : `- ${marker} ${text}`;
}

/** What one item itself says, without its children. */
function itemText(item: Item): string {
  // Docling leaves `text` empty for a formula it did not decode and keeps the printed characters in `orig`.
  const text = (item.text || item.orig).trim();
  if (text === "") return "";
  const marks = HEADING_LABELS[item.label];
  if (marks !== undefined) return `${"#".repeat(Math.min(marks + item.level, MAX_HEADING_LEVEL))} ${oneLine(text)}`;
  if (item.label === "list_item") return listItemText(item, oneLine(text));
  return item.label === "code" ? `\`\`\`\n${text}\n\`\`\`` : text;
}

/**
 * Where the text of a later page starts. Docling counts one place past the text
 * before it, which is right when it joined the two with a space. When it closed up
 * a word split by the page break, the count falls inside that word, and the whole
 * word stays on the page where it began.
 */
function startOfPart(characters: readonly string[], counted: number): number {
  if (/^\s?$/.test(characters[counted - 1] ?? "")) return counted;
  const space = characters.findIndex((character, index) => index >= counted && /\s/.test(character));
  return space === -1 ? characters.length : space;
}

/** An item's text on each page it was printed on; one part for nearly every item. */
function partsByPage(item: Item): { page?: number; text: string }[] {
  const text = item.text || item.orig;
  const starts = item.prov.filter(({ page_no }, index) => index === 0 || page_no !== item.prov[index - 1]!.page_no);
  if (starts.length < 2) return [{ page: starts[0]?.page_no, text }];
  // Docling counts whole characters, where a JavaScript string counts some, such as emoji, twice.
  const characters = [...text];
  const cuts = starts.map(({ charspan }, index) => (index === 0 ? 0 : startOfPart(characters, charspan[0])));
  return starts.map(({ page_no }, index) => ({ page: page_no, text: characters.slice(cuts[index], cuts[index + 1]).join("").trim() }));
}

/** Every item of the document by its `#/texts/3` style address. */
function itemsByRef(document: DoclingDocument): Map<string, Item> {
  const { schema_name: _name, pages: _pages, body: _body, ...lists } = document;
  return new Map(Object.entries(lists).flatMap(([list, items]) => items.map((item, index) => [`#/${list}/${index}`, item] as const)));
}

/** Collects the document's blocks in reading order, each item once. */
class BlockReader {
  readonly blocks: Block[] = [];
  readonly #items: Map<string, Item>;
  readonly #seen = new Set<string>();
  /** Items whose text a table cell already gave. */
  readonly #inCell = new Set<Item>();
  readonly #budget = new TableBudget();
  #page = 1;

  constructor(document: DoclingDocument) {
    this.#items = itemsByRef(document);
    this.#readChildren(document.body);
  }

  #readChildren(parent: Item, only: (child: Item) => boolean = () => true): void {
    for (const { $ref } of parent.children) {
      const child = this.#items.get($ref);
      if (child === undefined) throw new Error(`it names ${$ref}, which is not there`);
      if (this.#seen.has($ref) || !only(child)) continue;
      this.#seen.add($ref);
      this.#read(child);
    }
  }

  /**
   * A cell with more than plain text gives its text itself and again in the items below `ref`.
   * @param cellText - What the cell says, with a space at each end.
   * @returns The part of `cellText` no item has matched yet, so that a repeated text is skipped only as often as the cell says it.
   */
  #skipTextOfCell(cellText: string, ref: string): string {
    const item = this.#items.get(ref);
    if (item === undefined || this.#inCell.has(item)) return cellText;
    const own = ` ${oneLine(item.text || item.orig)} `;
    const isInCell = own.trim() !== "" && cellText.includes(own);
    if (isInCell) this.#inCell.add(item);
    return item.children.reduce((rest, { $ref }) => this.#skipTextOfCell(rest, $ref), isInCell ? cellText.replace(own, () => "  ") : cellText);
  }

  #writeTable(item: Item, table: Table): void {
    const page = item.prov[0]?.page_no;
    if (page === undefined) throw new Error("a table does not say which page it is on");
    const other = item.prov.find(({ page_no }) => page_no !== page)?.page_no;
    if (other !== undefined) throw new Error(`a table runs over pages ${page} and ${other}, and does not say which rows are on which`);
    // Captions are printed before what they describe; Docling lists them among its children. One may be on another page.
    this.#readChildren(item, (child) => child.label === "caption");
    this.#page = page;
    for (const { ref, text } of table.table_cells) if (ref !== undefined) this.#skipTextOfCell(` ${oneLine(text)} `, ref.$ref);
    this.#write(tableText(table, this.#budget) ?? UNREADABLE_TABLE, false);
  }

  #writeText(item: Item): void {
    const [first, ...continued] = partsByPage(item);
    this.#write(itemText({ ...item, text: first!.text }), item.label === "list_item");
    for (const part of continued) {
      this.#page = part.page!;
      this.#write(part.text, false);
    }
  }

  #write(text: string, isListItem: boolean): void {
    if (text !== "") this.blocks.push({ page: this.#page, text, isListItem, isNotice: text === UNREADABLE_TABLE });
  }

  #read(item: Item): void {
    if (item.content_layer === "furniture") return;
    this.#page = item.prov[0]?.page_no ?? this.#page;
    if (item.data !== undefined) this.#writeTable(item, item.data);
    else if (!this.#inCell.has(item)) this.#writeText(item);
    this.#readChildren(item);
  }
}

/** The blocks of one page, followed by the mark that ends it. */
function pageText(blocks: readonly Block[], page: number, pages: number): string {
  const joined = blocks.map((block, index) => {
    const isListContinued = index > 0 && block.isListItem && blocks[index - 1]!.isListItem;
    return `${index === 0 ? "" : isListContinued ? "\n" : "\n\n"}${block.text}`;
  }).join("");
  return `${joined === "" ? "" : `${joined}\n\n`}-- ${page} of ${pages} --`;
}

/** Write a checked document page by page. */
function render(document: DoclingDocument): RenderedDocument {
  const pages = Object.keys(document.pages).length;
  for (let page = 1; page <= pages; page++) if (!(String(page) in document.pages)) throw new Error(`its pages are not numbered 1 to ${pages}`);
  const { blocks } = new BlockReader(document);
  const byPage = Array.from({ length: pages }, (): Block[] => []);
  for (const block of blocks) {
    const page = byPage[block.page - 1];
    if (page === undefined) throw new Error(`it puts text on page ${block.page} of ${pages}`);
    page.push(block);
  }
  const content = byPage.map((page, index) => pageText(page, index + 1, pages)).join("\n\n");
  return { content, pages, hasText: blocks.some((block) => !block.isNotice) };
}

/**
 * Write Docling's JSON output as text with a mark after each page.
 * @throws When the JSON is not a complete Docling document.
 */
export function renderDoclingDocument(json: string): RenderedDocument {
  try {
    return render(documentSchema.parse(JSON.parse(json)));
  } catch (cause) {
    const reason = cause instanceof z.ZodError ? z.prettifyError(cause) : (cause as Error).message;
    throw new Error(`Docling's output could not be read: ${reason}`, { cause });
  }
}
