/**
 * Startup URL lines for `llmwiki view`.
 *
 * A non-wildcard bind keeps the original single readiness URL built from the bind
 * host. A wildcard bind (`0.0.0.0` / `::`) has no single address a browser can use
 * (`http://0.0.0.0:PORT` fails the per-connection Host check), so the primary URL
 * becomes a reachable loopback one and every other usable interface address is
 * listed separately, followed by the operator's allowed hostnames.
 *
 * The extra list is informational and a snapshot of the interfaces at startup:
 * the server's Host policy does not depend on it, so a DHCP renewal keeps working
 * even though these printed URLs go stale.
 */

import type { NetworkInterfaceInfo } from "os";
import { canonicalIp } from "./host-policy.js";

const LOOPBACK_IPV4 = "127.0.0.1";
const LOOPBACK_IPV6 = "::1";
const LINK_LOCAL_IPV6_PREFIX = /^fe[89ab]/i;

/** The URL set to announce for a started viewer. */
export interface ReadyUrls {
  /** URL for the `Viewer ready at` line and for `--open`. */
  primary: string;
  /** Extra lines, already formatted, printed after the primary line. */
  additional: string[];
}

/** Facts about a started viewer that decide which URLs to print. */
export interface ReadyUrlInput {
  /** Host the server was asked to bind. */
  host: string;
  /** Address the OS reports for the listener. */
  address: string;
  port: number;
  wildcard: boolean;
  allowedHosts: readonly string[];
}

/** Bracket an IPv6 literal for use in a URL; leave names and IPv4 alone. */
function urlHost(host: string): string {
  return host.includes(":") ? `[${host}]` : host;
}

/** `http://host:port` with IPv6 literals bracketed. */
function httpUrl(host: string, port: number): string {
  return `http://${urlHost(host)}:${port}`;
}

/** True for an address a browser can use in a URL: not internal, and not link-local IPv6 (needs a zone). */
function isListableInterface(info: NetworkInterfaceInfo, includeIpv6: boolean): boolean {
  if (info.internal) return false;
  if (String(info.family).endsWith("4")) return true;
  return includeIpv6 && !LINK_LOCAL_IPV6_PREFIX.test(info.address);
}

/** Non-internal interface addresses reachable through the wildcard listener. */
function interfaceUrls(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
  port: number,
  includeIpv6: boolean,
): string[] {
  const urls = new Set<string>();
  for (const infos of Object.values(interfaces)) {
    for (const info of infos ?? []) {
      if (isListableInterface(info, includeIpv6)) urls.add(httpUrl(info.address, port));
    }
  }
  return [...urls];
}

/**
 * Build the URLs to print. `interfaces` is `os.networkInterfaces()`, passed in so the
 * output is deterministic under test.
 */
export function buildReadyUrls(
  input: ReadyUrlInput,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
): ReadyUrls {
  const { host, address, port, wildcard, allowedHosts } = input;
  if (!wildcard) return { primary: httpUrl(host, port), additional: [] };
  const isIpv6Wildcard = canonicalIp(address) !== "0.0.0.0";
  const primary = httpUrl(isIpv6Wildcard ? LOOPBACK_IPV6 : LOOPBACK_IPV4, port);
  const additional = [
    ...interfaceUrls(interfaces, port, isIpv6Wildcard).map((url) => `Also reachable at ${url}`),
    ...allowedHosts.map((name) => `Also reachable at ${httpUrl(name, port)} (allowed host)`),
  ];
  return { primary, additional };
}
