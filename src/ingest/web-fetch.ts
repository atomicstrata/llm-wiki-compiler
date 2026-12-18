/**
 * Fetch one web document with a single deadline and a fresh destination check
 * at every hop. Unlike connectors, web sources can use HTTP and arbitrary
 * public hosts. Reuse the connector address policy and dial only a checked IP.
 */
import { lookup } from "node:dns/promises";
import type { LookupAddress } from "node:dns";
import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { pipeline } from "node:stream/promises";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { resolvePinnedAddress } from "../connectors/confined-fetch-hops.js";

const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const TIMEOUT_MS = 30_000;
const MAX_BYTES = 32 * 1024 * 1024;

/** Only a complete origin can grant access, never a path or wildcard. */
function privateOrigin(raw: string): string {
  const url = new URL(raw);
  if (!/^https?:\/\/[^/?#\\*@]+\/?$/i.test(raw) || url.href !== url.origin + "/") {
    throw new Error("Expected a private HTTP(S) origin without a path, query or credentials");
  }
  return url.origin;
}

/** Resolve once. Explicit operator exceptions still use a pinned address. */
async function destinations(url: URL, allowed: Set<string>) {
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Web ingestion requires an HTTP(S) URL without credentials");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (allowed.has(url.origin)) {
    const addresses = await lookup(host, { all: true });
    if (!addresses.length) throw new Error("Web source did not resolve");
    return addresses.sort((a, b) => a.family - b.family);
  }
  const resolved = await resolvePinnedAddress(host, {});
  if (resolved.kind === "refused") {
    throw new Error(`Web source ${url.origin} resolved to a private address. Only for trusted sites, use --allow-private-origin or SDK allowedPrivateOrigins.`);
  }
  if (resolved.kind !== "ok") throw new Error(resolved.reason.replace("connector host", "Web source"));
  return resolved.addresses;
}

const CONNECT_FAILURES = new Set(["ENETUNREACH", "EHOSTUNREACH", "ECONNREFUSED", "EADDRNOTAVAIL", "ETIMEDOUT"]);

/** Only retry failed connections, never an HTTP response, TLS error or body read. */
async function get(url: URL, allowed: Set<string>, signal: AbortSignal): Promise<IncomingMessage> {
  const addresses = await destinations(url, allowed);
  for (const [index, address] of addresses.entries()) {
    signal.throwIfAborted();
    try {
      return await requestAt(url, address, signal);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!code || !CONNECT_FAILURES.has(code) || index === addresses.length - 1) throw error;
    }
  }
  throw new Error("Web source did not resolve");
}

/** Retain the URL authority for HTTP and TLS, not for a second DNS lookup. */
function requestAt(url: URL, { address, family }: LookupAddress, signal: AbortSignal): Promise<IncomingMessage> {
  const transport = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const request = transport.get({
      hostname: address, family, agent: false, signal,
      port: url.port || undefined, path: url.pathname + url.search,
      servername: isIP(url.hostname.replace(/^\[|\]$/g, "")) ? "" : url.hostname,
      headers: { Host: url.host, Accept: "*/*", "Accept-Encoding": "gzip, deflate, br, identity", "User-Agent": "llmwiki" },
    }, resolve);
    request.on("error", reject);
  });
}

/** Apply independent limits to the wire representation and expanded document. */
async function* bounded(stream: AsyncIterable<Buffer>) {
  let total = 0;
  for await (const chunk of stream) {
    total += chunk.length;
    if (total > MAX_BYTES) throw new Error("Web response exceeds 32 MiB");
    yield chunk;
  }
}

/** Accept the standard web compression formats and the legacy gzip alias. */
function responseDecoder(encoding: string) {
  switch (encoding) {
    case "identity": return null;
    case "gzip":
    case "x-gzip": return createGunzip();
    case "deflate": return createInflate();
    case "br": return createBrotliDecompress();
    default: throw new Error("Unsupported web response encoding");
  }
}

/** Pipeline cancellation also tears down a stalled or truncated response. */
async function readBody(response: IncomingMessage, signal: AbortSignal): Promise<Buffer> {
  const encoding = response.headers["content-encoding"]?.toLowerCase() ?? "identity";
  const chunks: Buffer[] = [];
  const collect = async (stream: AsyncIterable<Buffer>) => {
    for await (const chunk of bounded(stream)) chunks.push(chunk);
  };
  const decoder = responseDecoder(encoding);
  if (decoder) await pipeline(response, bounded, decoder, collect, { signal });
  else await pipeline(response, collect, { signal });
  return Buffer.concat(chunks);
}

/** Resolve relative redirects against the current URL and release each response. */
async function retrieve(url: URL, allowed: Set<string>, signal: AbortSignal) {
  for (let redirects = 0; ; redirects++) {
    const response = await get(url, allowed, signal);
    try {
      const status = response.statusCode ?? 0;
      if (REDIRECTS.has(status) && response.headers.location) {
        if (redirects >= MAX_REDIRECTS) throw new Error("Web redirect limit exceeded");
        url = new URL(response.headers.location, url);
        continue;
      }
      if (status < 200 || status >= 300) throw new Error(`Failed to fetch ${url}: HTTP ${status}`);
      const bytes = await readBody(response, signal);
      url.hash = "";
      return { bytes, finalUrl: url.href, mediaType: response.headers["content-type"] ?? null };
    } finally {
      response.destroy();
    }
  }
}

/** Race DNS as well as the socket; a late lookup cannot start a request. */
export async function fetchWebDocument(raw: string, privateOrigins: readonly string[]) {
  const allowed = new Set(privateOrigins.map(privateOrigin));
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("Web fetch timed out"));
      controller.abort();
    }, TIMEOUT_MS);
  });
  try {
    return await Promise.race([retrieve(new URL(raw), allowed, controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
