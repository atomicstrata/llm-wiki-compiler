/**
 * Web ingestion policy at the real HTTP boundary. Use only local fixtures,
 * and keep an exception for one origin from authorizing any other origin.
 */
import { afterEach, expect, it } from "bun:test";
import { brotliCompressSync, constants, deflateSync, gzipSync } from "node:zlib";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWiki } from "../src/sdk/wiki.js";
import { fetchWebDocument } from "../src/ingest/web-fetch.js";
import ingestWeb from "../src/ingest/web.js";
import { serveRoutes } from "./fixtures/web-ingest-server.js";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { while (closers.length) await closers.pop()!(); });

it("refuses local web sources unless the operator names the origin", async () => {
  const server = await serveRoutes({});
  closers.push(server.close);
  await expect(ingestWeb(server.ipBase)).rejects.toThrow(/private address/);
  await expect(ingestWeb(server.hostBase)).rejects.toThrow(/localhost.*--allow-private-origin/);
  await expect(ingestWeb(server.ipBase, [server.ipBase.replace("http:", "https:")])).rejects.toThrow(/private address/);
  const withCredentials = server.ipBase.replace("//", "//user:pass@");
  await expect(ingestWeb(withCredentials, [server.ipBase])).rejects.toThrow(/without credentials/);
});

it("follows five redirects but refuses a sixth and omits fragments from retrieval metadata", async () => {
  const routes = Object.fromEntries(Array.from({ length: 6 }, (_, i) =>
    [`/${i}`, { status: 302, headers: { location: `/${i + 1}#section` }, body: "" }]));
  const server = await serveRoutes({ ...routes, "/6": { body: "done" } });
  closers.push(server.close);
  const get = (n: number) => fetchWebDocument(server.ipBase + "/" + n, [server.ipBase]);
  await expect(get(0)).rejects.toThrow(/redirect limit/);
  expect((await get(1)).finalUrl).toBe(server.ipBase + "/6");
});

it("limits gzip wire bytes even when the decoded document fits", async () => {
  // Stored DEFLATE blocks add framing bytes to the exact-limit payload.
  const body = gzipSync(Buffer.alloc(32 * 1024 * 1024), { level: 0 });
  expect(body.length).toBeGreaterThan(32 * 1024 * 1024);
  await expect(encodedFetch("gzip", body)).rejects.toThrow(/exceeds 32 MiB/);
});

/** Both representations must independently fit the download limit. */
async function encodedFetch(encoding: string, body: Buffer) {
  const server = await serveRoutes({ "/": { headers: { "content-encoding": encoding }, body } });
  closers.push(server.close);
  return fetchWebDocument(server.ipBase, [server.ipBase]);
}

it("does not carry private access across a redirect to another origin", async () => {
  const target = await serveRoutes({});
  closers.push(target.close);
  const start = await serveRoutes({ "/": { status: 302, headers: { location: target.ipBase }, body: "" } });
  closers.push(start.close);
  await expect(ingestWeb(start.ipBase, [start.ipBase])).rejects.toThrow(/private address/);
});

for (const [location, error] of [["/", /redirect limit/], ["ftp://example.org/", /HTTP\(S\)/]] as const) {
  it(`checks redirects to ${location} even on a trusted origin`, async () => {
    const server = await serveRoutes({ "/": { status: 307, headers: { location }, body: "" } });
    closers.push(server.close);
    await expect(ingestWeb(server.ipBase, [server.ipBase])).rejects.toThrow(error);
  });
}

const encoders = {
  gzip: gzipSync,
  "x-gzip": gzipSync,
  deflate: deflateSync,
  br: (data: Buffer) => brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 1 } }),
};

for (const [encoding, encode] of Object.entries(encoders)) {
  it(`restores the original bytes for ${encoding}`, async () => {
    const data = Buffer.from("Sample article — café");
    expect((await encodedFetch(encoding, encode(data))).bytes).toEqual(data);
  });

  it(`limits the decompressed size for ${encoding}`, async () => {
    const body = encode(Buffer.alloc(32 * 1024 * 1024 + 1));
    await expect(encodedFetch(encoding, body)).rejects.toThrow(/exceeds 32 MiB/);
  });
}

it("refuses unsupported encodings instead of interpreting them as text", async () => {
  await expect(encodedFetch("unknown", Buffer.from("text"))).rejects.toThrow(/Unsupported web response encoding/);
});

it("scopes an SDK private origin to one call and rejects paths as grants", async () => {
  const root = await mkdtemp(join(tmpdir(), "wiki-web-"));
  closers.push(() => rm(root, { recursive: true, force: true }));
  const body = gzipSync("<article><p>Our internal guide explains how to create, edit and review a wiki page.</p></article>");
  const server = await serveRoutes({ "/": { headers: { "content-type": "text/html", "content-encoding": "gzip" }, body } });
  closers.push(server.close);
  const source = server.ipBase;
  const wiki = createWiki({ root });
  await expect(wiki.ingest({ source, allowedPrivateOrigins: [source + "/path"] })).rejects.toThrow(/origin without/);
  const result = await wiki.ingest({ source, allowedPrivateOrigins: [source] });
  expect(result.filename).toEndWith(".md");
  await expect(wiki.ingest({ source })).rejects.toThrow(/private address/);
});
