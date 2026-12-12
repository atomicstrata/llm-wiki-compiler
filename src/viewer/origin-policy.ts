/**
 * Request authority checks shared by every viewer route.
 * Specific binds preserve their configured Host/Origin rules; wildcard binds
 * delegate to the per-connection policy. Keep this separate from URL path
 * parsing, which must not depend on a caller supplying a nonempty bind host.
 */
import type { IncomingMessage } from "node:http";
import { isWildcardRequestAllowed } from "./host-policy.js";

/** Only the listener facts needed by the request policy. */
interface OriginPolicyConfig {
  host: string;
  port: number;
  wildcardBind?: boolean;
  allowedHosts?: readonly string[];
}

/** Apply Host / Origin / Sec-Fetch-Site checks before route lookup or disk reads. */
export function validateOriginHeaders(req: IncomingMessage, config: OriginPolicyConfig): boolean {
  const hostAndOriginOk = config.wildcardBind === true
    ? isWildcardRequestAllowed(wildcardRequestFacts(req), config.allowedHosts ?? [])
    : validateBoundHostAndOrigin(req, config);
  return hostAndOriginOk && req.headers["sec-fetch-site"] !== "cross-site";
}

/** Preserve the existing authority rules for a bind to one configured address. */
function validateBoundHostAndOrigin(req: IncomingMessage, config: OriginPolicyConfig): boolean {
  const host = req.headers.host;
  if (!host || !isAcceptableHost(host, config)) return false;
  const origin = req.headers.origin;
  if (typeof origin === "string" && origin.length > 0) {
    if (!isSameOrigin(origin, config)) return false;
  }
  return true;
}

/** Derive wildcard authority from the actual connection, not startup interface lists. */
function wildcardRequestFacts(req: IncomingMessage) {
  const origin = req.headers.origin;
  return {
    hostHeader: req.headers.host,
    origin: typeof origin === "string" && origin.length > 0 ? origin : undefined,
    localAddress: req.socket.localAddress,
    localPort: req.socket.localPort,
  };
}

/** Compare against the configured bind and its existing loopback alias. */
function isAcceptableHost(hostHeader: string, config: OriginPolicyConfig): boolean {
  for (const acceptable of buildAcceptableHostHeaders(config)) {
    if (hostHeader === acceptable) return true;
  }
  return false;
}

/** Every Host header accepted by a specific bind. */
function buildAcceptableHostHeaders(config: OriginPolicyConfig): string[] {
  const formattedBind = formatHostHeader(config.host, config.port);
  const accepted = [formattedBind];
  if (config.host === "127.0.0.1" || config.host === "::1") {
    accepted.push(`localhost:${config.port}`);
  }
  return accepted;
}

/** Preserve the configured-bind Origin comparison without changing its semantics. */
function isSameOrigin(origin: string, config: OriginPolicyConfig): boolean {
  try {
    const parsed = new URL(origin);
    const expectedHostname = normalizeHostnameForOrigin(config.host);
    const originHostname = normalizeHostnameForOrigin(parsed.hostname);
    return originHostname === expectedHostname && Number(parsed.port) === config.port;
  } catch {
    return false;
  }
}

/** IPv6 literals need brackets in a Host header; IPv4 and names do not. */
function formatHostHeader(host: string, port: number): string {
  if (host.includes(":")) return `[${host}]:${port}`;
  return `${host}:${port}`;
}

/** Compare parsed IPv6 hostnames in bare lowercase form. */
function normalizeHostnameForOrigin(host: string): string {
  let h = host.toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  return h;
}
