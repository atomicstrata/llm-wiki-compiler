/**
 * Deterministic unit tests for the wildcard-bind Host / Origin policy.
 *
 * `host-policy.ts` is a set of pure functions, so every normalization and
 * rejection rule is checked here without a socket. Real-server coverage lives
 * in `viewer-wildcard-server.test.ts`.
 */

import { describe, expect, it } from "bun:test";
import {
  acceptWildcardHost,
  canonicalIp,
  isLoopbackAddress,
  isOriginForAcceptedHost,
  isWildcardAddress,
  isWildcardRequestAllowed,
  normalizeAllowedHosts,
} from "../src/viewer/host-policy.js";

const PORT = 54391;

/** Run the Host check for one connection and return the accepted host or null. */
function accept(hostHeader: string | undefined, localAddress: string | undefined, allowed: string[] = [], port = PORT) {
  return acceptWildcardHost({ hostHeader, localAddress, localPort: port }, allowed);
}

describe("canonicalIp", () => {
  it.each([
    ["192.168.1.10", "192.168.1.10"],
    ["::ffff:192.168.1.10", "192.168.1.10"],
    ["::ffff:c0a8:010a", "192.168.1.10"],
    ["0:0:0:0:0:ffff:7f00:1", "127.0.0.1"],
    ["::1", "0:0:0:0:0:0:0:1"],
    ["0000:0000:0000:0000:0000:0000:0000:0001", "0:0:0:0:0:0:0:1"],
    ["2001:DB8::1", "2001:db8:0:0:0:0:0:1"],
    ["::", "0:0:0:0:0:0:0:0"],
  ])("normalizes %s to %s", (input, expected) => {
    expect(canonicalIp(input)).toBe(expected);
  });

  it.each(["evil.example", "fe80::1%en0", "1.2.3", "::1::2", "", "[::1]", "999.1.1.1"])(
    "rejects the non-literal or zoned value %j",
    (input) => {
      expect(canonicalIp(input)).toBeNull();
    },
  );
});

describe("address classification", () => {
  it.each(["0.0.0.0", "::", "0:0:0:0:0:0:0:0", "::ffff:0.0.0.0"])("treats %s as a wildcard", (address) => {
    expect(isWildcardAddress(address)).toBe(true);
  });

  it.each(["127.0.0.1", "::1", "192.168.1.10", "fe80::1%en0", "not-an-ip"])("does not treat %s as a wildcard", (address) => {
    expect(isWildcardAddress(address)).toBe(false);
  });

  it.each(["127.0.0.1", "::1", "::ffff:127.0.0.1", "0:0:0:0:0:0:0:1"])("treats %s as loopback", (address) => {
    expect(isLoopbackAddress(address)).toBe(true);
  });

  it.each(["192.168.1.10", "::ffff:192.168.1.10", "127.0.0.2", "fe80::1%en0"])("does not treat %s as loopback", (address) => {
    expect(isLoopbackAddress(address)).toBe(false);
  });
});

describe("acceptWildcardHost - IP literals follow the connection", () => {
  it("accepts the IPv4 address and port the connection reached", () => {
    expect(accept(`192.168.1.10:${PORT}`, "192.168.1.10")).toEqual({ hostname: "192.168.1.10", port: PORT });
  });

  it("accepts an IPv4 Host on an IPv4-mapped local address (dual-stack :: bind)", () => {
    expect(accept(`192.168.1.10:${PORT}`, "::ffff:192.168.1.10")).not.toBeNull();
  });

  it("accepts a bracketed IPv6 Host in any spelling of the local address", () => {
    expect(accept(`[2001:db8::1]:${PORT}`, "2001:DB8:0:0:0:0:0:1")).not.toBeNull();
    expect(accept(`[2001:0db8::0001]:${PORT}`, "2001:db8::1")).not.toBeNull();
  });

  it("rejects a Host naming a different local IP than the one reached", () => {
    expect(accept(`192.168.1.11:${PORT}`, "192.168.1.10")).toBeNull();
    expect(accept(`127.0.0.1:${PORT}`, "192.168.1.10")).toBeNull();
  });

  it("rejects the wildcard address itself", () => {
    expect(accept(`0.0.0.0:${PORT}`, "127.0.0.1")).toBeNull();
    expect(accept(`[::]:${PORT}`, "::1")).toBeNull();
  });

  it("rejects a Host whose port differs from the connection's local port", () => {
    expect(accept(`192.168.1.10:${PORT + 1}`, "192.168.1.10")).toBeNull();
    expect(accept("192.168.1.10", "192.168.1.10")).toBeNull();
  });

  it("treats a missing port as port 80", () => {
    expect(accept("192.168.1.10", "192.168.1.10", [], 80)).not.toBeNull();
  });
});

describe("acceptWildcardHost - rejections", () => {
  it.each([
    ["a missing Host header", undefined],
    ["an empty Host header", ""],
    ["an unbracketed IPv6 literal", `::1:${PORT}`],
    ["userinfo", `user@192.168.1.10:${PORT}`],
    ["a path", `192.168.1.10:${PORT}/x`],
    ["an out-of-range port", "192.168.1.10:99999"],
    ["whitespace", `192.168.1.10 :${PORT}`],
    ["a bracketed IPv4", `[192.168.1.10]:${PORT}`],
  ])("rejects %s", (_label, hostHeader) => {
    expect(accept(hostHeader, "192.168.1.10")).toBeNull();
  });

  it("rejects a zoned IPv6 literal Host in both raw and percent-encoded form", () => {
    expect(accept(`[fe80::1%en0]:${PORT}`, "fe80::1%en0")).toBeNull();
    expect(accept(`[fe80::1%25en0]:${PORT}`, "fe80::1%en0")).toBeNull();
  });

  it("fails closed when the connection address or port is unavailable", () => {
    expect(accept(`127.0.0.1:${PORT}`, undefined)).toBeNull();
    expect(accept(`127.0.0.1:${PORT}`, "")).toBeNull();
    expect(acceptWildcardHost({ hostHeader: `127.0.0.1:${PORT}`, localAddress: "127.0.0.1", localPort: undefined }, [])).toBeNull();
    expect(accept(`localhost:${PORT}`, "not-an-ip")).toBeNull();
  });

  it("does not accept a name that is not allowed, whatever the connection", () => {
    expect(accept(`evil.example:${PORT}`, "192.168.1.10")).toBeNull();
    expect(accept(`evil.example:${PORT}`, "127.0.0.1")).toBeNull();
    expect(accept(`mymac.local:${PORT}`, "192.168.1.10", ["other.local"])).toBeNull();
  });
});

describe("acceptWildcardHost - localhost", () => {
  it.each(["127.0.0.1", "::ffff:127.0.0.1", "::1", "0:0:0:0:0:0:0:1"])(
    "accepts localhost on the loopback connection %s",
    (localAddress) => {
      expect(accept(`localhost:${PORT}`, localAddress)).toEqual({ hostname: "localhost", port: PORT });
      expect(accept(`LocalHost:${PORT}`, localAddress)).not.toBeNull();
    },
  );

  it.each(["192.168.1.10", "::ffff:192.168.1.10", "2001:db8::1", "fe80::1%en0"])(
    "rejects localhost on the non-loopback connection %s",
    (localAddress) => {
      expect(accept(`localhost:${PORT}`, localAddress)).toBeNull();
    },
  );
});

describe("acceptWildcardHost - allowed hostnames", () => {
  it("accepts an exact allowed name case-insensitively with the connection's port", () => {
    expect(accept(`MyMac.Local:${PORT}`, "192.168.1.10", ["mymac.local"])).toEqual({ hostname: "mymac.local", port: PORT });
  });

  it("does not match suffixes or subdomains", () => {
    expect(accept(`a.mymac.local:${PORT}`, "192.168.1.10", ["mymac.local"])).toBeNull();
    expect(accept(`mymac.local.evil.example:${PORT}`, "192.168.1.10", ["mymac.local"])).toBeNull();
    expect(accept(`mymac.local.:${PORT}`, "192.168.1.10", ["mymac.local"])).toBeNull();
  });

  it("still requires the connection's port", () => {
    expect(accept(`mymac.local:${PORT + 1}`, "192.168.1.10", ["mymac.local"])).toBeNull();
  });

  it("accepts an allowed name reached over link-local IPv6 while rejecting zoned literals", () => {
    expect(accept(`mymac.local:${PORT}`, "fe80::1%en0", ["mymac.local"])).not.toBeNull();
    expect(accept(`[fe80::1%25en0]:${PORT}`, "fe80::1%en0", ["mymac.local"])).toBeNull();
  });
});

describe("isOriginForAcceptedHost", () => {
  const accepted = { hostname: "192.168.1.10", port: PORT };

  it("accepts the same scheme, hostname and port", () => {
    expect(isOriginForAcceptedHost(`http://192.168.1.10:${PORT}`, accepted)).toBe(true);
  });

  it.each([
    ["a different scheme", `https://192.168.1.10:${PORT}`],
    ["a different port", `http://192.168.1.10:${PORT + 1}`],
    ["the default port instead of the viewer port", "http://192.168.1.10"],
    ["a different host", `http://192.168.1.11:${PORT}`],
    ["a name for the same address", `http://mymac.local:${PORT}`],
    ["the null origin", "null"],
    ["garbage", "not a url"],
  ])("rejects %s", (_label, origin) => {
    expect(isOriginForAcceptedHost(origin, accepted)).toBe(false);
  });

  it("compares IPv6 origins after normalization, unwrapping IPv4-mapped forms", () => {
    const v6 = { hostname: "2001:db8:0:0:0:0:0:1", port: PORT };
    expect(isOriginForAcceptedHost(`http://[2001:DB8::1]:${PORT}`, v6)).toBe(true);
    expect(isOriginForAcceptedHost(`http://[::ffff:192.168.1.10]:${PORT}`, accepted)).toBe(true);
  });

  it("uses the effective default port for an accepted port-80 host", () => {
    const portEighty = { hostname: "mymac.local", port: 80 };
    expect(isOriginForAcceptedHost("http://mymac.local", portEighty)).toBe(true);
    expect(isOriginForAcceptedHost("http://mymac.local:80", portEighty)).toBe(true);
    expect(isOriginForAcceptedHost("https://mymac.local", portEighty)).toBe(false);
  });
});

describe("isWildcardRequestAllowed", () => {
  const base = { hostHeader: `192.168.1.10:${PORT}`, origin: undefined, localAddress: "192.168.1.10", localPort: PORT };

  it("accepts a request without an Origin", () => {
    expect(isWildcardRequestAllowed(base, [])).toBe(true);
  });

  it("checks Origin against the accepted Host, not the bind", () => {
    expect(isWildcardRequestAllowed({ ...base, origin: `http://192.168.1.10:${PORT}` }, [])).toBe(true);
    expect(isWildcardRequestAllowed({ ...base, origin: `http://127.0.0.1:${PORT}` }, [])).toBe(false);
    expect(isWildcardRequestAllowed({ ...base, origin: "https://evil.example" }, [])).toBe(false);
  });

  it("requires an allowed name's Origin to use that same name", () => {
    const named = { ...base, hostHeader: `mymac.local:${PORT}` };
    expect(isWildcardRequestAllowed({ ...named, origin: `http://mymac.local:${PORT}` }, ["mymac.local"])).toBe(true);
    expect(isWildcardRequestAllowed({ ...named, origin: `http://192.168.1.10:${PORT}` }, ["mymac.local"])).toBe(false);
  });
});

describe("normalizeAllowedHosts", () => {
  it("lowercases and de-duplicates exact hostnames", () => {
    expect(normalizeAllowedHosts(["MyMac.local", "mymac.local", "host-1"])).toEqual(["mymac.local", "host-1"]);
  });

  it("accepts an empty list", () => {
    expect(normalizeAllowedHosts([])).toEqual([]);
  });

  it.each([
    "*.local",
    "*",
    "",
    " mymac.local",
    "http://mymac.local",
    "mymac.local:8080",
    "mymac.local/path",
    "user@mymac.local",
    "mymac.local.",
    ".local",
    "my_mac.local",
    "-bad.local",
    "mymac..local",
    "localhost",
    "LOCALHOST",
    "192.168.1.10",
    "10.0.0.1.5",
    "::1",
    "[::1]",
    "fe80::1%en0",
    "a".repeat(64) + ".local",
    "mymäc.local",
  ])("rejects %j", (entry) => {
    expect(() => normalizeAllowedHosts([entry])).toThrow(/Invalid allowed host/);
  });

  it("names the offending entry", () => {
    expect(() => normalizeAllowedHosts(["ok.local", "*.bad"])).toThrow(/"\*\.bad"/);
  });
});
