/**
 * @file test/fixtures/viewer-fetch.ts
 * @description Shared HTTP fetch helpers for viewer subprocess tests.
 *
 * Several viewer suites spin up the `llmwiki view` CLI and issue real fetches
 * against the bound loopback address. `fetchJson` / `fetchText` are identical
 * boilerplate across those files, so they live here once (the deduped form
 * fallow flags otherwise). Each takes a {@link ViewerProcessHandle} and a
 * pathname and returns the parsed response.
 */

import http from "http";
import net from "net";
import type { ViewerProcessHandle } from "./run-cli-server.js";

/** GET `pathname` against the viewer and return its status plus parsed body
 *  (JSON when the response is `application/json`, otherwise raw text). */
export async function fetchJson(
  handle: ViewerProcessHandle,
  pathname: string,
): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`http://${handle.host}:${handle.port}${pathname}`);
  const body = res.headers.get("content-type")?.includes("application/json")
    ? await res.json()
    : await res.text();
  return { status: res.status, body };
}

/** GET `pathname` against the viewer and return its status, Content-Type, and text body. */
export async function fetchText(
  handle: ViewerProcessHandle,
  pathname: string,
): Promise<{ status: number; contentType: string | null; body: string }> {
  const res = await fetch(`http://${handle.host}:${handle.port}${pathname}`);
  return {
    status: res.status,
    contentType: res.headers.get("Content-Type"),
    body: await res.text(),
  };
}

/**
 * GET `pathname` from the address `connectTo` with exact request headers.
 * `fetch` discards a custom `Host`, so tests of the Host / Origin policy use
 * node:http. Resolves the status and raw body.
 */
export function getWithHeaders(
  connectTo: string,
  port: number,
  pathname: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const family = net.isIPv6(connectTo) ? 6 : 4;
    // Tests own short-lived listeners whose ephemeral ports may be reused.
    // Keep each request tied to a fresh connection, not an earlier listener.
    http.get({ host: connectTo, port, path: pathname, family, headers, agent: false }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    }).on("error", reject);
  });
}
