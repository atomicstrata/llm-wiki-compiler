/**
 * @file test/fixtures/web-lazy-probe.ts
 * @description Child-process probe for the web-ingest lazy-import test.
 *
 * Run in a fresh process so the module cache holds nothing a sibling test
 * loaded. Imports the web-ingest module, reports whether jsdom is loaded,
 * ingests the URL given as argv[2], then reports again. Prints one JSON line.
 */

import path from "node:path";

/**
 * Whether jsdom has been loaded into this process. jsdom is CommonJS, so each
 * of its files lands in the shared module cache the moment it is evaluated;
 * observing the cache (rather than mocking jsdom) leaves the import untouched.
 */
function isJsdomLoaded(): boolean {
  return Object.keys(require.cache).some((file) => file.includes(`${path.sep}node_modules${path.sep}jsdom${path.sep}`));
}

const { default: ingestWeb } = await import("../../src/ingest/web.js");
const loadedAfterImport = isJsdomLoaded();
const result = await ingestWeb(process.argv[2], [new URL(process.argv[2]).origin]);
const loadedAfterIngest = isJsdomLoaded();
console.log(JSON.stringify({ loadedAfterImport, loadedAfterIngest, title: result.title, content: result.content }));
