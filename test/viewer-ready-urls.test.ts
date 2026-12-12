/** Startup URL selection for `llmwiki view`, with the interface table injected for determinism. */

import { describe, expect, it } from "bun:test";
import type { NetworkInterfaceInfo } from "os";
import { buildReadyUrls } from "../src/viewer/ready-urls.js";

const PORT = 54391;

/** One interface-table entry; only the fields the URL builder reads matter. */
function nic(address: string, family: "IPv4" | "IPv6", internal = false): NetworkInterfaceInfo {
  return { address, family, internal } as NetworkInterfaceInfo;
}

const INTERFACES = {
  lo0: [nic("127.0.0.1", "IPv4", true), nic("::1", "IPv6", true)],
  en0: [nic("192.168.1.10", "IPv4"), nic("fe80::1", "IPv6"), nic("2001:db8::10", "IPv6")],
  en1: [nic("192.168.1.10", "IPv4")],
  utun0: undefined,
};

describe("buildReadyUrls", () => {
  it("keeps the single bind URL for a non-wildcard bind", () => {
    const input = { host: "192.168.1.10", address: "192.168.1.10", port: PORT, wildcard: false, allowedHosts: [] };
    expect(buildReadyUrls(input, INTERFACES)).toEqual({ primary: `http://192.168.1.10:${PORT}`, additional: [] });
  });

  it("brackets an IPv6 bind host", () => {
    const input = { host: "::1", address: "::1", port: PORT, wildcard: false, allowedHosts: [] };
    expect(buildReadyUrls(input, INTERFACES).primary).toBe(`http://[::1]:${PORT}`);
  });

  it("uses loopback as primary and lists IPv4 interfaces for a 0.0.0.0 bind", () => {
    const input = { host: "0.0.0.0", address: "0.0.0.0", port: PORT, wildcard: true, allowedHosts: [] };
    expect(buildReadyUrls(input, INTERFACES)).toEqual({
      primary: `http://127.0.0.1:${PORT}`,
      additional: [`Also reachable at http://192.168.1.10:${PORT}`],
    });
  });

  it("adds routable IPv6 but not link-local IPv6 for a :: bind, and uses [::1] as primary", () => {
    const input = { host: "::", address: "::", port: PORT, wildcard: true, allowedHosts: [] };
    expect(buildReadyUrls(input, INTERFACES)).toEqual({
      primary: `http://[::1]:${PORT}`,
      additional: [
        `Also reachable at http://192.168.1.10:${PORT}`,
        `Also reachable at http://[2001:db8::10]:${PORT}`,
      ],
    });
  });

  it("lists allowed hostnames last, marked as allowed hosts", () => {
    const input = { host: "0.0.0.0", address: "0.0.0.0", port: PORT, wildcard: true, allowedHosts: ["mymac.local"] };
    expect(buildReadyUrls(input, INTERFACES).additional.at(-1)).toBe(
      `Also reachable at http://mymac.local:${PORT} (allowed host)`,
    );
  });
});
