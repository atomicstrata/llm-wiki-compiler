/**
 * @file test/ingest-web-lazy.test.ts
 * @description Web ingestion loads jsdom (and Readability and Turndown) only
 * when a URL is actually ingested.
 *
 * The web-ingest module is reachable from every CLI command, and jsdom alone
 * added about 100 ms to the start-up of commands that never touch the web.
 * Importing the module must not load jsdom; ingesting a URL must still turn
 * the page into markdown, both in a fresh child process (so no sibling test's
 * module cache can mask the import) and through the real CLI.
 */

import { describe, it, expect, afterEach } from "bun:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runCLI, expectCLIExit, CLI_RUNTIME_FLAGS } from "./fixtures/run-cli.js";
import { spawnCaptured } from "./fixtures/spawn-captured.js";

const PAGE = `<!doctype html><html><head><title>Lazy Loading</title></head><body>
<article><h1>Lazy Loading</h1><p>Deferring heavy modules until they are needed keeps
command start-up fast for every command that never uses them.</p>
<p>Only the web ingestion path pays for the HTML parser.</p></article></body></html>`;

/** Serve PAGE on a local port for one test; returns its URL and a closer. */
async function servePage(): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/lazy`, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); });

/** Milliseconds allowed for any one child process; the direct child is killed when it passes. */
const CHILD_TIMEOUT_MS = 45_000;
const PROBE = path.resolve("test/fixtures/web-lazy-probe.ts");

describe("web ingestion loads jsdom lazily", () => {
  it("does not load jsdom on import, only when a URL is ingested", async () => {
    const page = await servePage();
    cleanups.push(page.close);
    const child = await spawnCaptured(process.execPath, [...CLI_RUNTIME_FLAGS, PROBE, page.url], { timeout: CHILD_TIMEOUT_MS });
    expect(child.error).toBeUndefined();
    expect(child.signal, `probe killed; stderr: ${child.stderr}`).toBeNull();
    expect(child.status, `probe stderr: ${child.stderr}`).toBe(0);
    const report = JSON.parse(child.stdout.trim().split("\n").at(-1) ?? "");
    expect(report.loadedAfterImport).toBe(false);
    expect(report.loadedAfterIngest).toBe(true);
    expect(report.title).toBe("Lazy Loading");
    expect(report.content).toContain("Only the web ingestion path pays for the HTML parser.");
  }, CHILD_TIMEOUT_MS + 15_000);

  it("ingests a URL through the real CLI into a markdown source", async () => {
    const page = await servePage();
    cleanups.push(page.close);
    const cwd = await mkdtemp(path.join(tmpdir(), "ingest-web-"));
    cleanups.push(() => rm(cwd, { recursive: true, force: true }));
    expectCLIExit(await runCLI(["ingest", page.url, "--allow-private-origin", new URL(page.url).origin], cwd, {}, { timeoutMs: CHILD_TIMEOUT_MS }), 0);
    const [file] = await readdir(path.join(cwd, "sources"));
    const saved = await readFile(path.join(cwd, "sources", file), "utf-8");
    expect(saved).toContain("Deferring heavy modules until they are needed");
    expect(saved).toContain(page.url);
  }, CHILD_TIMEOUT_MS + 15_000);
});
