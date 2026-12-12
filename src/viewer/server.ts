/**
 * Local read-only HTTP server for the llmwiki viewer.
 *
 * Built on Node's `http` module (no framework). The spec's mandatory
 * security headers (CSP, CORP, nosniff, Referrer-Policy) and the
 * Host / Origin / Sec-Fetch-Site rejection rules from
 * §Non-Negotiable Security Requirements apply to **every response**,
 * including 404s for unregistered paths and 403s for bad origin — see
 * `handleRequest` for the ordering rationale.
 *
 * Page and graph data come from the frozen `ViewerSnapshot`. Health, reviews,
 * and workflow receipts have their existing live read contracts. Resource
 * endpoints re-verify confined source/artifact bytes per request: a successful
 * startup snapshot must never authorize serving bytes changed afterwards.
 *
 * Host / Origin on a bind to one address are checked against that address here;
 * a wildcard bind (`0.0.0.0` / `::`) has no single address, so `host-policy.ts`
 * checks them per connection instead.
 *
 * The two page endpoints live in `api-pages.ts` and the shared response
 * writers in `respond.ts`, so this file stays about transport: bind,
 * headers, origin policy, and route dispatch.
 */

import http from "http";
import type { IncomingMessage, ServerResponse } from "http";
import { AddressInfo } from "net";
import { buildHealthResponse } from "./health.js";
import { handleApiPage, handleApiPages } from "./api-pages.js";
import { handleApiArtifact } from "./api-artifacts.js";
import { handleApiSource } from "./api-sources.js";
import { loadShellTemplate } from "./shell.js";
import { ASSETS_DIR, handleAsset } from "./static-assets.js";
import { searchPages } from "./search.js";
import { workflowStatus } from "../workflow-history/status.js";
import { buildWorkflowRunsEnvelope } from "./workflow-runs.js";
import { listCandidatePage } from "../compiler/candidates.js";
import { buildReviewsEnvelope, REVIEW_LIST_LIMIT } from "./reviews.js";
import { tryRenderBody, writeJson, writeJsonError, writeRenderFailed } from "./respond.js";
import type { ViewerSnapshot } from "./types.js";
import { buildViewerSnapshot } from "./snapshot.js";
import {
  ViewerSnapshotManager,
  DEFAULT_REFRESH_INTERVAL_MS,
} from "./snapshot-manager.js";
import { handleApiWorkflowRun, type ViewerDeps } from "./workflow-run-projection.js";
import { handleApiStageOutput, parseStageOutputPath } from "./workflow-artifact.js";
import { handleApiWorkflowPdf, parsePdfPath } from "./workflow-pdf.js";
import { collectSourceReview } from "./source-review/report.js";
import { isWildcardAddress, isWildcardRequestAllowed, normalizeAllowedHosts } from "./host-policy.js";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1"]);

/**
 * True when loopback-only features may run: a loopback bind address, never a wildcard bind.
 * A wildcard bind is LAN mode for every client, including one connecting through 127.0.0.1,
 * so these features stay off for all of them.
 */
function isLoopbackBind(config: ViewerServerConfig): boolean {
  return config.wildcardBind !== true && LOOPBACK_HOSTS.has(config.host);
}

/** Exact CSP string the spec mandates. Pinned here to keep the test contract obvious. */
const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self'; " +
  "img-src 'self' data:; font-src 'self'; connect-src 'self'; " +
  "frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'";

/** Configuration knobs accepted by `startViewerServer`. */
interface ViewerServerConfig {
  /** @experimental Opt-in, loopback-only source comparison. Off by default. */
  sourceChanges?: boolean;
  /** Opt-in journey navigation; never advertised on a non-loopback bind. */
  workflowJourneys?: boolean;
  /** Listening host. `--allow-lan` callers set this to a non-loopback bind address. */
  host: string;
  /** Listening port. `0` lets the OS pick a free port. */
  port: number;
  /**
   * Extra exact hostnames accepted in `Host` on a wildcard (`0.0.0.0` / `::`) bind.
   * Validated and lowercased at startup. Meaningless on any other bind, where it is an error.
   */
  allowedHosts?: readonly string[];
  /** Set once bound: the listener's real address is a wildcard. Never supplied by callers. */
  wildcardBind?: boolean;
  /** Optional fixed live-provider deadline; omitted uses the run-proportionate default. */
  providerTimeoutMs?: number;
  /** Minimum interval in milliseconds between on-request snapshot rebuilds. Omitted or <= 0 keeps the snapshot static. */
  refreshIntervalMs?: number;
}

/** Handle returned by `startViewerServer`. */
interface ViewerServerHandle {
  /** Actual port the server bound to (resolves `port: 0`). */
  port: number;
  /** Actual host the server bound to. */
  host: string;
  /** Address the OS reports for the listener (`0.0.0.0` or `::` on a wildcard bind). */
  address: string;
  /** True when the listener is bound to every interface; the per-connection Host policy applies. */
  wildcard: boolean;
  /** Normalized allowed hostnames in effect (empty unless supplied on a wildcard bind). */
  allowedHosts: readonly string[];
  /** Graceful shutdown — resolves when all sockets have drained and refreshing has stopped (waiting a bounded time for a rebuild in flight). */
  close(): Promise<void>;
}

/**
 * Bind the configured server to its host/port and resolve once `listen`
 * fires. Errors during bind (occupied port, invalid host) reject so the
 * CLI surfaces a clean failure instead of hanging. The internal config
 * the request handler uses is the actually-bound port — not the one the
 * caller passed in — so `--port 0` correctly accepts Host headers that
 * carry the OS-assigned port.
 */
export async function startViewerServer(
  snapshot: ViewerSnapshot,
  config: ViewerServerConfig,
  deps: ViewerDeps = {},
): Promise<ViewerServerHandle> {
  const allowedHosts = normalizeAllowedHosts(config.allowedHosts ?? []);
  const boundConfig: ViewerServerConfig = { ...config, allowedHosts, wildcardBind: false };
  const snapshotManager = new ViewerSnapshotManager(snapshot, {
    root: snapshot.root,
    refreshIntervalMs: config.refreshIntervalMs,
  });
  const server = createRequestServer(snapshotManager, boundConfig, deps);
  await listenOn(server, config);
  const address = server.address() as AddressInfo | null;
  if (!address) throw new Error("server bound but address is null");
  boundConfig.port = address.port;
  boundConfig.wildcardBind = isWildcardAddress(address.address);
  const closeServer = async (): Promise<void> => {
    // Dispose first so a request draining during shutdown cannot start a rebuild.
    const rebuildSettled = snapshotManager.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rebuildSettled;
  };
  if (allowedHosts.length > 0 && !boundConfig.wildcardBind) {
    await closeServer();
    throw new Error("allowedHosts applies only to a wildcard bind (0.0.0.0 or ::).");
  }
  return {
    host: config.host,
    address: address.address,
    wildcard: boundConfig.wildcardBind,
    allowedHosts,
    port: address.port,
    close: closeServer,
  };
}

/** Build the HTTP server whose every request goes through `handleRequest`. */
function createRequestServer(
  snapshotManager: ViewerSnapshotManager,
  config: ViewerServerConfig,
  deps: ViewerDeps,
): http.Server {
  return http.createServer((req, res) => {
    handleRequest(req, res, snapshotManager, config, deps).catch((err) => {
      // Per spec: never return raw thrown error text to the client.
      // The per-route handlers catch render/sanitize failures locally
      // and emit `render_failed`; reaching here means a genuinely
      // unexpected bug, so surface a generic envelope.
      void err;
      if (!res.headersSent) {
        writeJsonError(res, 500, "internal_error", "Unexpected server error.");
      }
    });
  });
}

/** Resolve once `server` listens on the configured host and port; reject on bind errors. */
function listenOn(server: http.Server, config: ViewerServerConfig): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(config.port, config.host);
  });
}

/** Options for the public {@link startViewer} constructor. */
export interface StartViewerOptions {
  /** @experimental Opt-in, loopback-only source comparison. Off by default. */
  sourceChanges?: boolean;
  /** Show journey links on loopback; enabled by default for this new SDK constructor. */
  workflowJourneys?: boolean;
  /** Absolute project root the viewer reads from. */
  root: string;
  /** Listening host. */
  host: string;
  /** Listening port (`0` lets the OS pick). */
  port: number;
  /** Override the live stage-projection provider deadline in milliseconds. */
  providerTimeoutMs?: number;
  /** Minimum interval in milliseconds between on-request snapshot rebuilds. Defaults to 5000 ms. */
  refreshIntervalMs?: number;
  /**
   * Exact hostnames (e.g. `mymac.local`) accepted in `Host` on a wildcard (`0.0.0.0` / `::`) bind,
   * in addition to the IP address each connection arrives on. Rejected on any other bind.
   */
  allowedHosts?: readonly string[];
}

/**
 * The GENERIC public viewer entry: build the frozen snapshot from `root` and start the
 * server, threading optional construction-time `deps` (e.g. a product's live
 * verified-stage projection provider). CORE owns snapshot construction here, so a
 * product operator entry injects a provider WITHOUT deep-importing `buildViewerSnapshot`
 * or reproducing snapshot building. The plain `llmwiki view` passes no deps.
 */
export async function startViewer(
  options: StartViewerOptions,
  deps: ViewerDeps = {},
): Promise<ViewerServerHandle> {
  const snapshot = await buildViewerSnapshot(options.root);
  const timeout = options.providerTimeoutMs;
  const config = {
    host: options.host,
    port: options.port,
    allowedHosts: options.allowedHosts,
    sourceChanges: options.sourceChanges,
    workflowJourneys: options.workflowJourneys ?? true,
    refreshIntervalMs: options.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL_MS,
    ...(timeout === undefined ? {} : { providerTimeoutMs: timeout }),
  };
  return startViewerServer(snapshot, config, deps);
}

/**
 * Dispatch a single request. The order matters:
 *   1. Set the mandatory security headers — every response carries them,
 *      including 404s for unknown paths and 403s for bad Host/Origin.
 *   2. Validate Host / Origin / Sec-Fetch-Site. Hostile-origin requests
 *      to unknown paths must still return 403, not a header-less 404.
 *   3. Dispatch to a registered route, or surface a JSON 404 envelope
 *      for anything else.
 * That ordering closes the DNS-rebind / cross-site leakage gap the
 * naive "404 first, then security" flow would leave behind.
 */
async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  snapshotManager: ViewerSnapshotManager,
  config: ViewerServerConfig,
  deps: ViewerDeps,
): Promise<void> {
  applySecurityHeaders(res);
  if (!validateOriginHeaders(req, config)) {
    writeJsonError(res, 403, "forbidden", "rejected by origin policy");
    return;
  }
  const url = new URL(req.url ?? "/", buildOriginBase(config));
  if (!isRouteRegistered(req.method, url.pathname)) {
    writeJsonError(res, 404, "not_found", `${req.method ?? "?"} ${url.pathname}`);
    return;
  }
  const snapshot = await snapshotManager.getSnapshot();
  await routeRegistered(req, res, url, snapshot, config, deps);
}

/**
 * Dispatch the request to whichever registered handler owns this path.
 * `isLoopback` controls whether the rendered citation chips include
 * `absolutePath` / editor-link payloads — non-loopback binds suppress
 * both per spec §Support Rail.
 */
async function routeRegistered(
  req: IncomingMessage,
  res: ServerResponse,
  parsedUrl: URL,
  snapshot: ViewerSnapshot,
  config: ViewerServerConfig,
  deps: ViewerDeps,
): Promise<void> {
  if (parsedUrl.pathname === "/") return handleShell(res);
  if (parsedUrl.pathname.startsWith("/assets/")) return handleAsset(res, parsedUrl.pathname);
  if (parsedUrl.pathname === "/api/reviews") return handleApiReviews(res, snapshot.root, sourceChangesEnabled(config));
  if (parsedUrl.pathname === "/api/source-changes") return handleSourceChanges(res, snapshot.root, config);
  const snapshotOnly = SNAPSHOT_ONLY_HANDLERS.get(parsedUrl.pathname);
  if (snapshotOnly) return snapshotOnly(res, snapshot);
  return routeLiveResources(res, parsedUrl, snapshot, config, deps);
}

/** Route request-time resource reads without mixing them with static shell dispatch. */
async function routeLiveResources(
  res: ServerResponse, parsedUrl: URL, snapshot: ViewerSnapshot,
  config: ViewerServerConfig, deps: ViewerDeps,
): Promise<void> {
  const isLoopback = isLoopbackBind(config);
  if (parsedUrl.pathname === "/api/workflow-runs") {
    const journeys = workflowJourneysEnabled(config, deps);
    return handleApiWorkflowRuns(res, snapshot.root, journeys);
  }
  if (parsedUrl.pathname === "/api/index") return handleApiIndex(res, snapshot, isLoopback);
  if (parsedUrl.pathname === "/api/search") return handleApiSearch(res, parsedUrl, snapshot);
  if (ARTIFACT_PATHS.has(parsedUrl.pathname)) return handleApiArtifact(res, snapshot, parsedUrl, isLoopback);
  if (parsedUrl.pathname.startsWith("/api/source/")) return handleApiSource(res, snapshot, parsedUrl.pathname, isLoopback);
  if (parsedUrl.pathname.startsWith("/api/page/")) {
    return handleApiPage(res, parsedUrl.pathname, snapshot, isLoopback);
  }
  if (parsedUrl.pathname.startsWith("/api/workflows/")) {
    return dispatchWorkflowRoute(res, parsedUrl.pathname, snapshot.root, deps, config);
  }
  // Unreachable: `isRouteRegistered` is the gate, and every branch
  // there has a matching dispatch above. If it ever fires, the two
  // functions have drifted — fail loudly rather than silently 404.
  throw new Error(`route registration drift: no handler for ${parsedUrl.pathname}`);
}

/** Enable journey navigation only for loopback with an explicit opt-in or provider. */
function workflowJourneysEnabled(config: ViewerServerConfig, deps: ViewerDeps): boolean {
  return isLoopbackBind(config) &&
    (config.workflowJourneys === true || deps.liveStageProjectionProvider !== undefined);
}

/**
 * The `/api/workflows/` family: the more specific `.../stage/:stageId/output` sub-path serves
 * artifact bytes, `.../runs/:runId/pdf` serves the run's final PDF member (P9.6) with its own
 * CSP, and the `.../runs/:runId` shape serves the per-run projection.
 */
function dispatchWorkflowRoute(
  res: http.ServerResponse, pathname: string, root: string, deps: ViewerDeps, config: ViewerServerConfig,
): Promise<void> {
  if (!isLoopbackBind(config)) {
    writeJsonError(res, 403, "loopback_only", "Workflow content is available on loopback only.");
    return Promise.resolve();
  }
  if (parseStageOutputPath(pathname) !== null) return handleApiStageOutput(res, pathname, root);
  if (parsePdfPath(pathname) !== null) {
    return handleApiWorkflowPdf(res, pathname, root, { provider: deps.liveStageProjectionProvider, timeoutMs: config.providerTimeoutMs });
  }
  return handleApiWorkflowRun(res, pathname, root, deps.liveStageProjectionProvider, config.providerTimeoutMs);
}

/**
 * Exact-path API routes whose handler needs only `(res, snapshot)` — collapsed
 * into one lookup table so adding such a route is a single map entry rather than
 * another `if` in `routeRegistered` (which keeps that dispatcher's branching, and
 * thus its complexity, flat). `/api/workflow-runs` and `/api/reviews` both read
 * from `snapshot.root` at request time. Routes with extra params (`/api/index`,
 * `/api/search`) and the prefix routes stay as explicit branches.
 */
const SNAPSHOT_ONLY_HANDLERS: ReadonlyMap<
  string,
  (res: ServerResponse, snapshot: ViewerSnapshot) => void | Promise<void>
> = new Map([
  ["/api/pages", handleApiPages],
  ["/api/health", handleApiHealth],
  ["/api/graph", handleApiGraph],
]);

/**
 * Exact-path registered routes for v1. Kept as a Set so additions are
 * just a string in one place and the membership test stays O(1).
 */
const ARTIFACT_PATHS: ReadonlySet<string> = new Set(["/api/artifact", "/api/artifact/content"]);

/** Exact registered paths, sharing artifact membership with dispatch. */
const REGISTERED_EXACT_PATHS: ReadonlySet<string> = new Set([
  "/",
  "/api/pages",
  "/api/index",
  "/api/health",
  "/api/search",
  "/api/graph",
  "/api/workflow-runs",
  "/api/reviews",
  "/api/source-changes",
  ...ARTIFACT_PATHS,
]);

/** Prefix routes preserve public resources and add product workflow projections. */
const REGISTERED_PATH_PREFIXES: readonly string[] = ["/assets/", "/api/page/", "/api/source/", "/api/workflows/"];

/** True when (method, path) is one of the v1 registered routes. */
function isRouteRegistered(method: string | undefined, pathname: string): boolean {
  if (method !== "GET") return false;
  if (REGISTERED_EXACT_PATHS.has(pathname)) return true;
  return REGISTERED_PATH_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/**
 * Stamp every response with the mandatory security headers. Called
 * first in `handleRequest` so unregistered-route 404s and bad-origin
 * 403s carry the same hardening as the v1 API responses.
 */
function applySecurityHeaders(res: ServerResponse): void {
  res.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
}

/**
 * Apply the Host / Origin / Sec-Fetch-Site rejection rules from
 * §Non-Negotiable Security Requirements. Returns false when a request
 * should be rejected with 403; the caller writes the error envelope.
 */
function validateOriginHeaders(req: IncomingMessage, config: ViewerServerConfig): boolean {
  const hostAndOriginOk = config.wildcardBind === true
    ? isWildcardRequestAllowed(wildcardRequestFacts(req), config.allowedHosts ?? [])
    : validateBoundHostAndOrigin(req, config);
  return hostAndOriginOk && req.headers["sec-fetch-site"] !== "cross-site";
}

/** Host / Origin rules for a bind to one address: compared against the configured bind. */
function validateBoundHostAndOrigin(req: IncomingMessage, config: ViewerServerConfig): boolean {
  const host = req.headers.host;
  if (!host || !isAcceptableHost(host, config)) return false;
  const origin = req.headers.origin;
  if (typeof origin === "string" && origin.length > 0) {
    if (!isSameOrigin(origin, config)) return false;
  }
  return true;
}

/** The per-connection facts the wildcard policy decides on. */
function wildcardRequestFacts(req: IncomingMessage) {
  const origin = req.headers.origin;
  return {
    hostHeader: req.headers.host,
    origin: typeof origin === "string" && origin.length > 0 ? origin : undefined,
    localAddress: req.socket.localAddress,
    localPort: req.socket.localPort,
  };
}

/**
 * True when the incoming `Host` header matches the configured bind.
 * Handles IPv4 (`127.0.0.1:PORT`), IPv6 (`[::1]:PORT` — clients always
 * bracket the host portion when the Host header carries a literal IPv6
 * address per RFC 3986/7230), and the `localhost` alias on both
 * loopback families.
 */
function isAcceptableHost(hostHeader: string, config: ViewerServerConfig): boolean {
  for (const acceptable of buildAcceptableHostHeaders(config)) {
    if (hostHeader === acceptable) return true;
  }
  return false;
}

/** Every Host header value we accept for the current bind. */
function buildAcceptableHostHeaders(config: ViewerServerConfig): string[] {
  const formattedBind = formatHostHeader(config.host, config.port);
  const accepted = [formattedBind];
  if (config.host === "127.0.0.1" || config.host === "::1") {
    accepted.push(`localhost:${config.port}`);
  }
  return accepted;
}

/** True when the incoming `Origin` resolves to our own host:port. */
function isSameOrigin(origin: string, config: ViewerServerConfig): boolean {
  try {
    const parsed = new URL(origin);
    const expectedHostname = normalizeHostnameForOrigin(config.host);
    const originHostname = normalizeHostnameForOrigin(parsed.hostname);
    return originHostname === expectedHostname && Number(parsed.port) === config.port;
  } catch {
    return false;
  }
}

/**
 * Format a Host header value for the given bind. IPv6 addresses must
 * be bracketed (`[::1]:54391`); IPv4 and named hosts go in bare. The
 * heuristic for "literal IPv6" is a colon in the host portion — domain
 * names and IPv4 dotted-quads never contain `:`.
 */
function formatHostHeader(host: string, port: number): string {
  if (host.includes(":")) return `[${host}]:${port}`;
  return `${host}:${port}`;
}

/**
 * Build a URL base suitable for the `new URL(req.url, base)` resolver.
 * IPv6 literal hosts must be bracketed inside a URL — `http://::1:PORT/`
 * is malformed and `new URL` throws. The bracketed form is the only
 * legal way to express a literal IPv6 host in a URL.
 */
function buildOriginBase(config: ViewerServerConfig): string {
  if (config.host.includes(":")) return `http://[${config.host}]:${config.port}`;
  return `http://${config.host}:${config.port}`;
}

/**
 * `URL.hostname` strips the brackets from a parsed IPv6 origin
 * (`new URL("http://[::1]/").hostname === "::1"`), so compare against
 * the bare form. Lowercased for case-insensitive equality (RFC 3986
 * says the host is case-insensitive).
 */
function normalizeHostnameForOrigin(host: string): string {
  let h = host.toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  return h;
}

/**
 * Serve the viewer shell. Reads `index.html` lazily through `loadShellTemplate`
 * (process-cached) and returns it verbatim with `Content-Type: text/html` — the
 * shell carries no per-request data, so the client's own `/api/pages` fetch is
 * the single source of the page list (see `shell.ts`). A missing template
 * surfaces as a 500 `shell_missing` so the rest of the routes stay usable when
 * the asset bundle is incomplete.
 */
async function handleShell(res: ServerResponse): Promise<void> {
  const template = await loadShellTemplate(ASSETS_DIR);
  if (template === null) {
    writeJsonError(res, 500, "shell_missing", "Viewer shell template not found on disk.");
    return;
  }
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(template);
}

/** `/api/index` — rendered `wiki/index.md` with resolved outgoing links. */
function handleApiIndex(
  res: ServerResponse,
  snapshot: ViewerSnapshot,
  isLoopback: boolean,
): void {
  if (!snapshot.index.available) {
    writeJsonError(res, 404, "index_unavailable", "wiki/index.md is not present.");
    return;
  }
  const rendered = tryRenderBody(snapshot.index.body, snapshot, isLoopback);
  if (rendered === null) {
    writeRenderFailed(res);
    return;
  }
  writeJson(res, 200, {
    html: rendered.html,
    outgoingLinks: snapshot.index.outgoingLinks,
    generatedAt: snapshot.generatedAt,
  });
}

/** Serve the frozen graph adjacency data for the `#/graph` route. */
function handleApiGraph(res: ServerResponse, snapshot: ViewerSnapshot): void {
  writeJson(res, 200, snapshot.graph);
}

/**
 * `/api/workflow-runs` — read-only projection of every workflow run's
 * status/classification. Runs live under `.llmwiki/workflows/runs/` (NOT in
 * the frozen snapshot), so this reads them at REQUEST time via the shared
 * `workflowStatus(root)` classifier — which already surfaces an
 * unavailable/corrupt store as a fail-visible `problem` row rather than an
 * empty list. Strictly read-only: no run-state mutation, status fields only
 * (no machine-local paths).
 */
async function handleApiWorkflowRuns(res: ServerResponse, root: string, journeys: boolean): Promise<void> {
  const envelope = buildWorkflowRunsEnvelope(await workflowStatus(root));
  writeJson(res, 200, journeys ? { ...envelope, workflowJourneys: true } : envelope);
}

/**
 * `/api/reviews` — read-only projection of the pending review queue.
 * Candidates live under `.llmwiki/candidates/` (NOT in the frozen snapshot),
 * so this reads them at REQUEST time. It reads a BOUNDED page rather than the
 * whole queue: `listCandidatePage` opens only the candidates it serves, so a
 * corpus held wholesale by `heldReasons: "all"` costs the same per request as a
 * handful. `total` still reports the real queue depth, which the client renders
 * as "showing N of M". Deliberately NOT folded into `/api/health`: that payload
 * is fetched by every route at bootstrap and must stay cheap. Strictly
 * read-only — no approve/reject, and the projection drops the candidate `body`
 * and every absolute path (see `buildReviewsEnvelope`).
 */
async function handleApiReviews(res: ServerResponse, root: string, sourceChanges: boolean): Promise<void> {
  const payload = buildReviewsEnvelope(await listCandidatePage(root, REVIEW_LIST_LIMIT));
  writeJson(res, 200, { ...payload, ...(sourceChanges ? { sourceChanges: true } : {}) });
}

/** Source bodies are never served through this opt-in route on a LAN binding. */
function sourceChangesEnabled(config: ViewerServerConfig): boolean {
  return config.sourceChanges === true && isLoopbackBind(config);
}

/** Read current source/page/proposal bytes on request, never from startup state. */
async function handleSourceChanges(res: ServerResponse, root: string, config: ViewerServerConfig): Promise<void> {
  res.setHeader("Cache-Control", "no-store");
  if (!sourceChangesEnabled(config)) {
    writeJsonError(res, 404, "not_found", "Source comparison is not enabled."); return;
  }
  writeJson(res, 200, await collectSourceReview(root));
}

/** `/api/health` — cheap status summary. */
async function handleApiHealth(res: ServerResponse, snapshot: ViewerSnapshot): Promise<void> {
  const health = await buildHealthResponse(snapshot);
  writeJson(res, 200, health);
}

/**
 * `/api/search?q=...` — substring search over the startup snapshot. The
 * query string is read directly from the parsed URL (Node's URL parser
 * has already percent-decoded it); `searchPages` does its own length
 * cap and tokenization. An empty or missing `q` returns an empty
 * results array, consistent with the no-tokens case.
 */
function handleApiSearch(
  res: ServerResponse,
  parsedUrl: URL,
  snapshot: ViewerSnapshot,
): void {
  const query = parsedUrl.searchParams.get("q") ?? "";
  writeJson(res, 200, searchPages(snapshot, query));
}
