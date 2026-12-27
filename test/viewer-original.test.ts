/**
 * @file test/viewer-original.test.ts
 * @description The viewer hands back the file a source was converted from, when
 * `ingest --keep-original` kept it. These run the real ingest and the real HTTP
 * server: the exact bytes come back, only a PDF may open in the browser, and an
 * edited, missing, forged or network request gets nothing.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { ingestSource } from "../src/commands/ingest.js";
import { KEPT_RECORD } from "../src/sources/originals-record.js";
import { startViewerServer } from "../src/viewer/server.js";
import { buildViewerSnapshot } from "../src/viewer/snapshot.js";
import { managedTempRoots } from "./fixtures/managed-temp-roots.js";
import { pagedPdf } from "./fixtures/paged-pdf.js";

const roots = managedTempRoots();
const PDF = pagedPdf(["North pier needs new piles", "South pier passed inspection"]);
let root: string;
let server: Awaited<ReturnType<typeof startViewerServer>> | undefined;

beforeEach(async () => { root = await roots.create("viewer-original"); });
afterEach(async () => { await server?.close(); server = undefined; await roots.cleanup(); });

/** Ingest one file from outside the project. */
async function ingest(name: string, bytes: Uint8Array | string, keepOriginal = true): Promise<void> {
  const file = path.join(await roots.create("viewer-original-in"), name);
  await writeFile(file, bytes);
  await ingestSource(root, file, [], { keepOriginal });
}

/** Serve the project and return a fetch for one source's routes; a request for the original names the current version, as the page does. */
async function serve(id: string, host = "127.0.0.1"): Promise<(rest?: string) => Promise<Response>> {
  server = await startViewerServer(await buildViewerSnapshot(root), { host, port: 0 });
  const base = `http://127.0.0.1:${server.port}/api/source/${encodeURIComponent(id)}`;
  return async (rest = "") => {
    if (rest !== "/original") return fetch(`${base}${rest}`);
    const revision = (await fetch(base)).headers.get("X-Source-Revision");
    return fetch(`${base}${rest}?revision=${revision}`);
  };
}

/** The one copy kept for a source. */
async function copyOf(id: string): Promise<string> {
  const folder = path.join(root, "originals", id);
  const [name] = (await readdir(folder)).filter((entry) => entry !== KEPT_RECORD);
  return path.join(folder, name!);
}

describe("the original file of a source", () => {
  it("is offered, and a PDF comes back exactly, to open in the browser", async () => {
    await ingest("report.pdf", PDF);
    const get = await serve("report.md");
    expect(await (await get()).json()).toMatchObject({ health: "ok", original: { isPdf: true, present: true } });
    const response = await get("/original");
    expect(Buffer.from(await response.arrayBuffer()).equals(PDF)).toBe(true);
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect(response.headers.get("Content-Disposition")).toStartWith('inline; filename="report.pdf"');
    expect(response.headers.get("Content-Security-Policy")).toStartWith("default-src 'none'");
    expect([response.headers.get("X-Content-Type-Options"), response.headers.get("Cache-Control")]).toEqual(["nosniff", "no-store"]);
  });

  it("only downloads when it is not a PDF, whatever its name says", async () => {
    const page = "<script>alert(1)</script>\n\nThe north pier needs 14 new piles.\n";
    await ingest("notes.md", page);
    const digest = createHash("sha256").update(page).digest("hex");
    const source = path.join(root, "sources/notes.md");
    for (const extension of ["md", "pdf"]) {
      await writeFile(path.join(root, "originals/notes.md", `${digest}.${extension}`), page);
      await writeFile(source, (await readFile(source, "utf-8")).replace(/^original: .*$/m, `original: ${digest}.${extension}`));
      const response = await (await serve("notes.md"))("/original");
      expect(await response.text()).toBe(page);
      expect(response.headers.get("Content-Type")).toBe("application/octet-stream");
      expect(response.headers.get("Content-Disposition")).toStartWith("attachment;");
      await server?.close();
    }
  });

  it("is not offered when none was kept", async () => {
    await ingest("report.pdf", PDF, false);
    const get = await serve("report.md");
    expect(await (await get()).json()).not.toHaveProperty("original");
    expect((await get("/original")).status).toBe(404);
  });

  it("is refused once it has been edited or removed", async () => {
    await ingest("report.pdf", PDF);
    const copy = await copyOf("report.md");
    const get = await serve("report.md");
    await writeFile(copy, "%PDF- edited");
    const edited = await get("/original");
    expect([edited.status, (await edited.text()).includes("edited")]).toEqual([409, false]);
    await rm(copy);
    expect(await (await get()).json()).toMatchObject({ original: { present: false } });
    expect((await get("/original")).status).toBe(409);
  });

  it("is never read from a name that is not a digest, or through a link out of the project", async () => {
    await ingest("report.pdf", PDF);
    const get = await serve("report.md");
    const folder = path.join(root, "originals/report.md");
    const outside = path.join(await roots.create("viewer-original-out"), "moved");
    await rename(folder, outside);
    await symlink(outside, folder, "junction");
    expect(await (await get()).json()).toMatchObject({ original: { present: false } });
    expect((await get("/original")).status).toBe(409);
    await mkdir(path.join(root, "private"));
    await writeFile(path.join(root, "private/secret.pdf"), PDF);
    await writeFile(path.join(root, "sources/report.md"), "---\ntitle: Report\noriginal: ../../private/secret.pdf\n---\n\nText.\n");
    expect(await (await get()).json()).not.toHaveProperty("original");
    expect((await get("/original")).status).toBe(404);
  });

  it("does not hide the source text when its folder is damaged", async () => {
    await ingest("report.pdf", PDF);
    await rm(path.join(root, "originals/report.md"), { recursive: true });
    await writeFile(path.join(root, "originals/report.md"), "not a folder");
    const get = await serve("report.md");
    expect(await (await get()).json()).toMatchObject({ health: "ok", original: { present: false } });
    expect(await (await get("/content")).text()).toContain("North pier needs new piles");
    expect((await get("/original")).status).toBe(409);
  });

  it("is neither offered nor served by a viewer shared on the network", async () => {
    await ingest("report.pdf", PDF);
    const get = await serve("report.md", "0.0.0.0");
    expect(await (await get()).json()).not.toHaveProperty("original");
    expect((await get("/original")).status).toBe(403);
  });

  it("belongs to a source the viewer lists, and has no routes below it", async () => {
    await ingest("report.pdf", PDF);
    const get = await serve("absent.md");
    expect((await get("/original")).status).toBe(404);
    expect((await get("/original/x")).status).toBe(400);
  });
});
