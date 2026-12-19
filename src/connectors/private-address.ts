/**
 * @file src/connectors/private-address.ts
 * @description Non-public IP classification for the connector SSRF policy.
 *
 * Every address a connector hostname resolves to — and every redirect hop —
 * must pass this classifier before the socket dials. Only IPv4-mapped addresses
 * and the RFC 6052 well-known NAT64 prefix inherit the embedded IPv4 policy.
 * Other IPv6 destinations must be ordinary global unicast.
 */

const HEX = /^[0-9a-fA-F]{1,4}$/;
type Ipv4Range = readonly [number, number, number, number, number, number, number, number];

const NON_PUBLIC_IPV4_RANGES: readonly Ipv4Range[] = [
  [0, 0, 0, 255, 0, 255, 0, 255],
  [10, 10, 0, 255, 0, 255, 0, 255],
  [127, 127, 0, 255, 0, 255, 0, 255],
  [169, 169, 254, 254, 0, 255, 0, 255],
  [172, 172, 16, 31, 0, 255, 0, 255],
  [192, 192, 168, 168, 0, 255, 0, 255],
  [100, 100, 64, 127, 0, 255, 0, 255],
  // Protocol assignments and TEST-NET-1, not the public remainder of 192.0/16.
  [192, 192, 0, 0, 0, 0, 0, 255],
  [192, 192, 0, 0, 2, 2, 0, 255],
  [192, 192, 88, 88, 99, 99, 0, 255], // Deprecated 6to4 relay and 6a44 relay anycast.
  [198, 198, 18, 19, 0, 255, 0, 255],
  [198, 198, 51, 51, 100, 100, 0, 255],
  [203, 203, 0, 0, 113, 113, 0, 255],
  [224, 255, 0, 255, 0, 255, 0, 255],
];

/** Return true when an IP address is private, local, link-local, documentation, or otherwise non-public. */
export function isPrivateAddress(address: string): boolean {
  const normalized = stripIpv6Brackets(address).toLowerCase();
  if (isIpv4Address(normalized)) return isPrivateIpv4(ipv4Parts(normalized));
  const parts = expandIpv6(normalized);
  if (!parts) return true;
  if (isMappedIpv4(parts) || isNat64(parts)) return isPrivateIpv4(hextetsToIpv4(parts[6], parts[7]));
  return !isOrdinaryGlobalUnicast(parts);
}

function stripIpv6Brackets(address: string): string {
  return address.startsWith("[") && address.endsWith("]") ? address.slice(1, -1) : address;
}

function isIpv4Address(address: string): boolean {
  return /^\d+\.\d+\.\d+\.\d+$/.test(address) && ipv4Parts(address).length === 4;
}

function ipv4Parts(address: string): number[] {
  const parts = address.split(".").map((part) => Number(part));
  return parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) ? parts : [];
}

function isPrivateIpv4(parts: number[]): boolean {
  if (parts.length !== 4) return true;
  return NON_PUBLIC_IPV4_RANGES.some((range) => matchesIpv4Range(parts, range));
}

function matchesIpv4Range(parts: number[], range: Ipv4Range): boolean {
  return parts.every((part, index) => part >= range[index * 2] && part <= range[index * 2 + 1]);
}

function expandIpv6(address: string): number[] | null {
  const noZone = address.split("%")[0];
  const prepared = replaceIpv4Tail(noZone);
  const [head, tail, extra] = prepared.split("::");
  if (extra !== undefined) return null;
  const headParts = parseHextets(head);
  const tailParts = tail === undefined ? [] : parseHextets(tail);
  if (!headParts || !tailParts) return null;
  const missing = 8 - headParts.length - tailParts.length;
  if (missing < 0 || (tail === undefined && missing !== 0)) return null;
  return [...headParts, ...Array(missing).fill(0), ...tailParts];
}

function replaceIpv4Tail(address: string): string {
  const lastColon = address.lastIndexOf(":");
  const tail = lastColon >= 0 ? address.slice(lastColon + 1) : address;
  if (!isIpv4Address(tail)) return address;
  const [a, b, c, d] = ipv4Parts(tail);
  return `${address.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
}

function parseHextets(section: string): number[] | null {
  if (section.length === 0) return [];
  const parts = section.split(":");
  if (!parts.every((part) => HEX.test(part))) return null;
  return parts.map((part) => Number.parseInt(part, 16));
}

/**
 * Restrict 2000::/3 using the IANA IPv6 Special-Purpose Address Registry.
 * Exclude all protocol assignments, even globally reachable service anycasts:
 * those exceptions are not general-purpose web destinations.
 */
function isOrdinaryGlobalUnicast([first, second]: number[]): boolean {
  if ((first & 0xe000) !== 0x2000) return false;
  if (first === 0x2001 && second < 0x0200) return false; // 2001::/23 (includes Teredo)
  if (first === 0x2001 && second === 0x0db8) return false; // 2001:db8::/32 documentation
  if (first === 0x2002) return false; // 2002::/16 6to4
  if (first === 0x3fff && second < 0x1000) return false; // 3fff::/20 documentation
  return true;
}

/** Match only ::ffff:0:0/96, not IPv4-translated or deprecated compatible forms. */
function isMappedIpv4(parts: number[]): boolean {
  return parts.slice(0, 5).every((part) => part === 0) && parts[5] === 0xffff;
}

/** Support DNS64 using 64:ff9b::/96, not the local-use translation prefix. */
function isNat64(parts: number[]): boolean {
  return parts[0] === 0x0064 && parts[1] === 0xff9b && parts.slice(2, 6).every((part) => part === 0);
}

function hextetsToIpv4(high: number, low: number): number[] {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff];
}
