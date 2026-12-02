/**
 * @file test/fixtures/web-ingest-server.ts
 * @description Local HTTP server and synthetic PDF bytes for web-ingestion tests.
 *
 * Tests describe each route as a status, headers and body; the server answers
 * only those paths (404 otherwise). It listens on 127.0.0.1, and because
 * `localhost` resolves to the same socket, a redirect from one name to the
 * other reproduces a cross-host redirect (http://127.0.0.1 → http://localhost)
 * without any network access.
 *
 * `minimalPdf` writes a tiny but structurally valid PDF (correct xref offsets)
 * with an optional text-showing content stream, so tests can exercise real
 * pdf-parse extraction, an image-only/scanned page (no text operators) and a
 * malformed body without binary fixture files.
 */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/** One canned HTTP answer. */
export interface CannedResponse {
  status?: number;
  headers?: Record<string, string>;
  body: string | Buffer;
}

/** A running test server. */
export interface WebIngestServer {
  /** Base URL using the IP literal, e.g. `http://127.0.0.1:1234`. */
  ipBase: string;
  /** Base URL using `localhost` for the same socket (a different URL host). */
  hostBase: string;
  close: () => Promise<void>;
}

/** Serve canned responses keyed by request path. */
export async function serveRoutes(routes: Record<string, CannedResponse>): Promise<WebIngestServer> {
  const server: Server = createServer((req, res) => {
    const route = routes[new URL(req.url ?? "/", "http://placeholder").pathname];
    if (!route) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
      return;
    }
    res.writeHead(route.status ?? 200, route.headers ?? {});
    res.end(route.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    ipBase: `http://127.0.0.1:${port}`,
    hostBase: `http://localhost:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** Escape a string for use inside a PDF literal string `( … )`. */
function pdfLiteral(text: string): string {
  return text.replace(/[\\()]/g, (char) => `\\${char}`);
}

/**
 * Build a one-page PDF. With `text`, the page shows it in Helvetica; without,
 * the page has an empty content stream, like a scan with no text layer.
 */
export function minimalPdf(text?: string, title?: string): Buffer {
  const stream = text === undefined ? "" : `BT /F1 12 Tf 20 100 Td (${pdfLiteral(text)}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Title (${pdfLiteral(title ?? "")}) >>`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = pdf.length;
  const entries = offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${entries}`;
  const info = title === undefined ? "" : ` /Info ${objects.length} 0 R`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${info} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}
