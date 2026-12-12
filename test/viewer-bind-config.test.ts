/**
 * Unit tests for `llmwiki view` flag resolution (`resolveBindConfig`): the
 * `--host` / `--allow-lan` privacy gate and `--allowed-host` validation.
 * Pure function calls, so no CLI process is spawned.
 */

import { describe, expect, it } from "bun:test";
import { resolveBindConfig } from "../src/commands/view.js";

describe("resolveBindConfig - privacy gate", () => {
  it("defaults to loopback with no allowed hosts", () => {
    expect(resolveBindConfig({})).toEqual({ host: "127.0.0.1", port: 0, allowedHosts: [] });
  });

  it.each(["0.0.0.0", "::", "0:0:0:0:0:0:0:0", "192.168.1.10"])("accepts --host %s with --allow-lan", (host) => {
    expect(resolveBindConfig({ host, allowLan: true }).host).toBe(host);
  });

  it("still requires --host and --allow-lan together", () => {
    expect(() => resolveBindConfig({ host: "0.0.0.0" })).toThrow(/Privacy gate: --host and --allow-lan must be supplied together/);
    expect(() => resolveBindConfig({ allowLan: true })).toThrow(/Privacy gate: --host and --allow-lan must be supplied together/);
  });

  it("rejects the literal host `*`, which the OS cannot bind", () => {
    expect(() => resolveBindConfig({ host: "*", allowLan: true })).toThrow(/--host \* is not a valid address.*0\.0\.0\.0/);
  });
});

describe("resolveBindConfig - --allowed-host", () => {
  it("normalizes names and passes them through", () => {
    const config = resolveBindConfig({ host: "0.0.0.0", allowLan: true, allowedHost: ["MyMac.local", "nas"] });
    expect(config.allowedHosts).toEqual(["mymac.local", "nas"]);
  });

  it("is an error without --allow-lan", () => {
    expect(() => resolveBindConfig({ allowedHost: ["mymac.local"] })).toThrow(/--allowed-host requires --allow-lan/);
  });

  it.each(["*.local", "192.168.1.10", "localhost", "mymac.local:8080", "http://mymac.local", ""])(
    "rejects the invalid name %j",
    (name) => {
      expect(() => resolveBindConfig({ host: "0.0.0.0", allowLan: true, allowedHost: [name] })).toThrow(/Invalid allowed host/);
    },
  );
});
