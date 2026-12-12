/**
 * CLI handler for `llmwiki view` — the local read-only web viewer.
 *
 * Responsibilities:
 *   - parse and validate the host/port/allow-lan symmetry (spec
 *     §Non-Negotiable Security Requirements: non-loopback bind requires
 *     BOTH `--allow-lan` AND `--host <host>`; either alone exits 1)
 *   - build the frozen `ViewerSnapshot` once at startup
 *   - start the HTTP server and emit a parseable readiness line so
 *     test fixtures (and the user) know what URL to point a browser at
 *   - register SIGINT / SIGTERM handlers for graceful shutdown
 */

import { spawn } from "child_process";
import { networkInterfaces } from "os";
import { startViewer } from "../viewer/server.js";
import { normalizeAllowedHosts } from "../viewer/host-policy.js";
import { buildReadyUrls } from "../viewer/ready-urls.js";

const LOOPBACK_HOST = "127.0.0.1";

/** Parsed CLI options. */
interface ViewCommandOptions {
  port?: string | number;
  host?: string;
  allowLan?: boolean;
  /** Repeatable `--allowed-host`: exact hostnames accepted on a wildcard bind. */
  allowedHost?: string[];
  open?: boolean;
}

/**
 * Run `llmwiki view`. Resolves once the server has bound; the returned
 * promise stays unresolved for the lifetime of the listening process so
 * Commander's exit semantics keep the event loop alive until the signal
 * handler closes the server.
 */
export default async function viewCommand(options: ViewCommandOptions): Promise<void> {
  const { host, port, allowedHosts } = resolveBindConfig(options);
  const root = process.cwd();
  const handle = await startViewer({ root, host, port, allowedHosts, workflowJourneys: false });
  const urls = buildReadyUrls(handle, networkInterfaces());
  process.stdout.write(`Viewer ready at ${urls.primary}\n`);
  for (const line of urls.additional) process.stdout.write(`${line}\n`);
  if (options.open) openInBrowser(urls.primary);
  registerShutdown(handle.close);
}

/**
 * Fire-and-forget native-shell open of the viewer URL. Failures here are
 * intentionally swallowed: a broken browser launch must not prevent the
 * server from keeping the readiness it just announced.
 */
function openInBrowser(url: string): void {
  const command =
    process.platform === "darwin" ? "open"
    : process.platform === "win32" ? "cmd"
    : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  const child = spawn(command, args, { stdio: "ignore", detached: true });
  child.on("error", () => undefined);
  child.unref();
}

/**
 * Apply the spec's host/port symmetry: `--allow-lan` and `--host`
 * together unlock non-loopback bind; either alone is a fatal error.
 */
export function resolveBindConfig(
  options: ViewCommandOptions,
): { host: string; port: number; allowedHosts: string[] } {
  const hostFlag = typeof options.host === "string" && options.host.length > 0;
  const allowLan = options.allowLan === true;
  const allowedHosts = normalizeAllowedHosts(options.allowedHost ?? []);
  assertAllowedHostsAllowLan(allowedHosts, allowLan);
  assertHostAllowLanSymmetry(hostFlag, allowLan);
  const host = hostFlag ? (options.host as string) : LOOPBACK_HOST;
  assertHostIsAddress(host);
  return { host, port: parsePort(options.port), allowedHosts };
}

/** Named hosts widen who may reach the viewer, so they need the same explicit opt-in as `--host`. */
function assertAllowedHostsAllowLan(allowedHosts: readonly string[], allowLan: boolean): void {
  if (allowedHosts.length === 0 || allowLan) return;
  throw new Error(
    "Privacy gate: --allowed-host requires --allow-lan (and a wildcard --host such as 0.0.0.0).",
  );
}

/** `*` is not an address the OS can bind; point at the real wildcard spellings instead of a bind failure. */
function assertHostIsAddress(host: string): void {
  if (host !== "*") return;
  throw new Error("--host * is not a valid address. Use 0.0.0.0 (IPv4) or :: (dual-stack) to listen on every interface.");
}

/** Reject `--host` and `--allow-lan` being supplied independently. */
function assertHostAllowLanSymmetry(hostFlag: boolean, allowLan: boolean): void {
  if (hostFlag === allowLan) return;
  throw new Error(
    "Privacy gate: --host and --allow-lan must be supplied together. " +
      "Use both to bind beyond loopback, or neither to keep the viewer on 127.0.0.1.",
  );
}

/** Coerce the optional --port string into a non-negative integer. */
function parsePort(raw: string | number | undefined): number {
  if (raw === undefined) return 0;
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!isValidPort(value)) {
    throw new Error(`Invalid --port value: ${raw}`);
  }
  return value;
}

/** True when `value` is an integer in the legal TCP port range [0, 65535]. */
function isValidPort(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 65535;
}

/** Install SIGINT/SIGTERM handlers that close the server gracefully. */
function registerShutdown(close: () => Promise<void>): void {
  const shutdown = async (): Promise<void> => {
    try {
      await close();
      process.exit(0);
    } catch {
      process.exit(1);
    }
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}
