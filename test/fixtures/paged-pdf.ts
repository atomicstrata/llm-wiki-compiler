/**
 * @file test/fixtures/paged-pdf.ts
 * @description Builds a small valid PDF with a few lines of text on each page.
 */

const HEADER = "%PDF-1.4\n";
const LINE_HEIGHT = 24;
const CATALOG = 1, PAGE_LIST = 2, FONT = 3, FIRST_PAGE = 4;

/** The objects of the document, in number order from 1; each page is followed by its text. */
function objectsFor(texts: readonly string[]): string[] {
  const pageNumbers = texts.map((_, index) => FIRST_PAGE + index * 2);
  const pages = texts.flatMap((text, index) => {
    const shown = text.split("\n").map((line) => `(${line}) Tj`).join(` 0 ${-LINE_HEIGHT} Td `);
    const stream = `BT /F1 18 Tf 72 700 Td ${shown} ET`;
    return [
      `<< /Type /Page /Parent ${PAGE_LIST} 0 R /MediaBox [0 0 612 792] /Contents ${pageNumbers[index]! + 1} 0 R /Resources << /Font << /F1 ${FONT} 0 R >> >> >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    ];
  });
  return [
    `<< /Type /Catalog /Pages ${PAGE_LIST} 0 R >>`,
    `<< /Type /Pages /Count ${texts.length} /Kids [${pageNumbers.map((number) => `${number} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...pages,
  ];
}

/** A PDF whose pages hold `texts` in order, one line per `\n`. The texts must not contain brackets or backslashes. */
export function pagedPdf(texts: readonly string[]): Buffer {
  const objects = objectsFor(texts);
  let body = HEADER;
  const offsets = objects.map((object, index) => {
    const offset = body.length;
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const rows = offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  const size = objects.length + 1;
  return Buffer.from(`${body}xref\n0 ${size}\n0000000000 65535 f \n${rows}trailer\n<< /Size ${size} /Root ${CATALOG} 0 R >>\nstartxref\n${body.length}\n%%EOF\n`, "latin1");
}
