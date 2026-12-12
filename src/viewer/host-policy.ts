/**
 * Per-connection Host / Origin policy for wildcard (`0.0.0.0` / `::`) viewer binds.
 *
 * A DNS-rebinding page makes the browser send an attacker-controlled hostname in
 * `Host`; it cannot make the browser send an IP literal the attacker does not
 * control. The viewer's single-canonical-address rule therefore moves from the
 * process to the connection: on a wildcard bind the canonical address of a request
 * is the local address the TCP connection actually reached
 * (`socket.localAddress` / `socket.localPort`), and `Host` is accepted only when it
 * names that address and port. Nothing here lists interfaces, so a DHCP renewal
 * changes what new connections see and the check follows it.
 *
 * Named hosts (`mymac.local`) are what rebinding uses, so they are never accepted
 * implicitly. The only names accepted are `localhost` on a loopback connection and
 * the exact hostnames the operator passed as `allowedHosts`.
 *
 * Everything is a pure function of its inputs so the normalization and rejection
 * rules are unit-testable without a socket. Missing connection data fails closed.
 * The policy never loosens the loopback-only features; those stay off for every
 * client of a wildcard bind (see `isLoopbackBind` in `server.ts`).
 */

import net from "net";

/** Port a Host or Origin without an explicit port refers to (the viewer speaks plain HTTP). */
const DEFAULT_HTTP_PORT = 80;
const MAX_PORT = 65535;
const IPV6_GROUP_COUNT = 8;
const IPV4_MAPPED_PREFIX_GROUPS = 5;
const IPV4_MAPPED_MARKER = 0xffff;
const BYTE_BITS = 8;
const BYTE_MASK = 0xff;
const MAX_HOSTNAME_LENGTH = 253;
const LOCALHOST = "localhost";

/** Canonical keys of the two loopback addresses the viewer treats as loopback. */
const LOOPBACK_KEYS: ReadonlySet<string> = new Set(["127.0.0.1", "0:0:0:0:0:0:0:1"]);
/** Canonical keys of the two wildcard addresses. */
const WILDCARD_KEYS: ReadonlySet<string> = new Set(["0.0.0.0", "0:0:0:0:0:0:0:0"]);

/** Bracketed IPv6 (zone characters kept so they can be rejected) or an unbracketed name/IPv4, then an optional port. */
const HOST_HEADER_PATTERN = /^(?:\[([0-9a-fA-F:.%]+)\]|([^:[\]\s/@?#%\\]+))(?::(\d{1,5}))?$/;
/** Dot-separated LDH labels of 1-63 characters each. */
const HOSTNAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** The Host value that passed the policy, in canonical form. */
export interface AcceptedHost {
  /** Lowercase hostname, or the canonical key of an IP literal (IPv4-mapped IPv6 unwrapped). */
  hostname: string;
  /** Effective port. */
  port: number;
}

/** What the policy needs to know about one request. */
export interface WildcardRequestFacts {
  hostHeader: string | undefined;
  /** `Origin` header, when the request carried a non-empty one. */
  origin: string | undefined;
  /** `req.socket.localAddress`: the interface the connection reached. */
  localAddress: string | undefined;
  /** `req.socket.localPort`. */
  localPort: number | undefined;
}

/** Remove an IPv6 zone identifier (`fe80::1%en0` becomes `fe80::1`). */
function stripZone(address: string): string {
  const zoneStart = address.indexOf("%");
  return zoneStart === -1 ? address : address.slice(0, zoneStart);
}

/** Replace a trailing dotted-quad (`::ffff:1.2.3.4`) with its two hex groups. */
function expandTrailingIpv4(text: string): string {
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (!tail.includes(".")) return text;
  const [a, b, c, d] = tail.split(".").map(Number);
  const high = ((a << BYTE_BITS) | b).toString(16);
  const low = ((c << BYTE_BITS) | d).toString(16);
  return `${text.slice(0, lastColon + 1)}${high}:${low}`;
}

/** Parse one side of a `::` split into numeric groups. */
function parseGroups(side: string): number[] {
  return side === "" ? [] : side.split(":").map((group) => parseInt(group, 16));
}

/** Parse a zone-free IPv6 literal into its eight 16-bit groups, or null. */
function parseIpv6Groups(raw: string): number[] | null {
  if (raw.includes("%") || !net.isIPv6(raw)) return null;
  const [left, right, extra] = expandTrailingIpv4(raw).split("::");
  if (extra !== undefined) return null;
  if (right === undefined) return parseGroups(left);
  const head = parseGroups(left);
  const tail = parseGroups(right);
  const fill = new Array<number>(IPV6_GROUP_COUNT - head.length - tail.length).fill(0);
  return [...head, ...fill, ...tail];
}

/** Dotted-quad text for the two groups an IPv4-mapped address carries. */
function mappedIpv4(high: number, low: number): string {
  return [high >> BYTE_BITS, high & BYTE_MASK, low >> BYTE_BITS, low & BYTE_MASK].join(".");
}

/**
 * Canonical comparison key for an IP literal, or null when `raw` is not one.
 * IPv4 keeps dotted-quad form; IPv6 becomes eight unpadded lowercase hex groups, so
 * `::1`, `0:0:0:0:0:0:0:1` and `[::0001]` agree. IPv4-mapped IPv6 unwraps to its
 * IPv4 key, because a dual-stack `::` bind reports IPv4 peers as `::ffff:a.b.c.d`.
 * A zone identifier makes the literal invalid; strip it first for socket addresses.
 */
export function canonicalIp(raw: string): string | null {
  if (net.isIPv4(raw)) return raw;
  const groups = parseIpv6Groups(raw);
  if (groups === null || groups.length !== IPV6_GROUP_COUNT) return null;
  const isMapped =
    groups.slice(0, IPV4_MAPPED_PREFIX_GROUPS).every((group) => group === 0) &&
    groups[IPV4_MAPPED_PREFIX_GROUPS] === IPV4_MAPPED_MARKER;
  if (isMapped) return mappedIpv4(groups[6], groups[7]);
  return groups.map((group) => group.toString(16)).join(":");
}

/** True when a socket address (zone allowed, IPv4-mapped allowed) is `127.0.0.1` or `::1`. */
export function isLoopbackAddress(address: string): boolean {
  const key = canonicalIp(stripZone(address));
  return key !== null && LOOPBACK_KEYS.has(key);
}

/**
 * True when a socket's bound address is `0.0.0.0` or `::`. The caller passes the
 * address the OS reports for the listener, so a spelling like `0:0:0:0:0:0:0:0`
 * is covered without string matching on what the user typed.
 */
export function isWildcardAddress(address: string): boolean {
  const key = canonicalIp(stripZone(address));
  return key !== null && WILDCARD_KEYS.has(key);
}

/** A parsed `Host` header. */
interface ParsedHost {
  /** Canonical IP key or lowercase name. */
  hostname: string;
  isIpLiteral: boolean;
  port: number;
}

/** Parse the optional port group, or null when it is out of range. */
function parsePort(raw: string | undefined): number | null {
  if (raw === undefined) return DEFAULT_HTTP_PORT;
  const port = Number(raw);
  return port <= MAX_PORT ? port : null;
}

/**
 * Parse a `Host` header into canonical parts. Rejects (null) zoned IP literals,
 * unbracketed IPv6, userinfo, paths and anything else that is not
 * `hostname[:port]` or `[ipv6][:port]`.
 */
function parseHostHeader(hostHeader: string): ParsedHost | null {
  const match = HOST_HEADER_PATTERN.exec(hostHeader);
  if (match === null) return null;
  const port = parsePort(match[3]);
  if (port === null) return null;
  const bracketed = match[1];
  if (bracketed !== undefined) {
    const key = bracketed.includes(":") ? canonicalIp(bracketed) : null;
    return key === null ? null : { hostname: key, isIpLiteral: true, port };
  }
  const bare = match[2];
  const ipv4Key = net.isIPv4(bare) ? canonicalIp(bare) : null;
  if (ipv4Key !== null) return { hostname: ipv4Key, isIpLiteral: true, port };
  return { hostname: bare.toLowerCase(), isIpLiteral: false, port };
}

/** True when `host` is acceptable for a connection that arrived on `localKey`. */
function isHostAcceptedForConnection(
  host: ParsedHost,
  localKey: string,
  allowedHosts: readonly string[],
): boolean {
  if (host.isIpLiteral) return host.hostname === localKey;
  if (host.hostname === LOCALHOST) return LOOPBACK_KEYS.has(localKey);
  return allowedHosts.includes(host.hostname);
}

/**
 * Decide whether a request's `Host` header is acceptable on a wildcard bind.
 * Returns the canonical accepted host (used to check `Origin`), or null to reject.
 * Fails closed when the connection's local address or port is unavailable.
 * Allowed hostnames match whatever address the connection arrived on, including
 * link-local IPv6, since only IP-literal Hosts carry the zone problem.
 */
export function acceptWildcardHost(
  facts: Pick<WildcardRequestFacts, "hostHeader" | "localAddress" | "localPort">,
  allowedHosts: readonly string[],
): AcceptedHost | null {
  const { hostHeader, localAddress, localPort } = facts;
  if (!hostHeader || !localAddress || localPort === undefined) return null;
  const localKey = canonicalIp(stripZone(localAddress));
  const host = parseHostHeader(hostHeader);
  if (localKey === null || host === null || host.port !== localPort) return null;
  if (!isHostAcceptedForConnection(host, localKey, allowedHosts)) return null;
  return { hostname: host.hostname, port: host.port };
}

/** Hostname of a parsed URL in the same canonical form `parseHostHeader` produces. */
function canonicalUrlHostname(hostname: string): string {
  const unbracketed = hostname.startsWith("[") ? hostname.slice(1, -1) : hostname;
  return canonicalIp(unbracketed) ?? unbracketed.toLowerCase();
}

/**
 * True when `origin` has the viewer's scheme (`http`), the accepted hostname and
 * the accepted effective port. Unparseable origins (including `null`) are rejected.
 */
export function isOriginForAcceptedHost(origin: string, accepted: AcceptedHost): boolean {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:") return false;
    const port = parsed.port === "" ? DEFAULT_HTTP_PORT : Number(parsed.port);
    return port === accepted.port && canonicalUrlHostname(parsed.hostname) === accepted.hostname;
  } catch {
    return false;
  }
}

/** True when a wildcard-bind request passes the Host check and, if present, the Origin check. */
export function isWildcardRequestAllowed(
  facts: WildcardRequestFacts,
  allowedHosts: readonly string[],
): boolean {
  const accepted = acceptWildcardHost(facts, allowedHosts);
  if (accepted === null) return false;
  return facts.origin === undefined || isOriginForAcceptedHost(facts.origin, accepted);
}

/** Why one allowed-host entry is invalid, or null when it is fine. */
function allowedHostProblem(name: string): string | null {
  if (name.length > MAX_HOSTNAME_LENGTH || !HOSTNAME_PATTERN.test(name)) {
    return "expected a bare hostname such as mymac.local (no scheme, port, path, wildcard or IPv6 zone)";
  }
  if (net.isIP(name) !== 0 || /^\d+$/.test(name.slice(name.lastIndexOf(".") + 1))) {
    return "IP addresses are accepted automatically per connection and cannot be listed";
  }
  if (name === LOCALHOST) {
    return "localhost is accepted automatically on loopback connections only";
  }
  return null;
}

/**
 * Validate and normalize `--allowed-host` / `allowedHosts` values: exact hostnames,
 * lowercased and de-duplicated. No wildcards or suffix patterns, no IP literals
 * (those follow the connection) and no `localhost`. Throws a message naming the
 * first bad entry.
 */
export function normalizeAllowedHosts(raw: readonly string[]): string[] {
  const normalized = new Set<string>();
  for (const entry of raw) {
    const name = entry.toLowerCase();
    const problem = allowedHostProblem(name);
    if (problem !== null) throw new Error(`Invalid allowed host ${JSON.stringify(entry)}: ${problem}.`);
    normalized.add(name);
  }
  return [...normalized];
}
