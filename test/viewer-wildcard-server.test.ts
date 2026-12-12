/**
 * Real-server coverage for the wildcard-bind (`0.0.0.0` / `::`) Host policy.
 *
 * Requests go through loopback (and a LAN address when the machine has one) with
 * explicit `Host` / `Origin` headers, because `fetch` cannot override `Host`.
 * The deterministic normalization and rejection cases live in
 * `viewer-host-policy.test.ts`; this file proves the server applies them per
 * connection and that existing binds and loopback-only restrictions are unchanged.
 */

import { afterEach, describe, expect, it } from "bun:test";
import net from "net";
import os from "os";
import { makeTempRoot } from "./fixtures/temp-root.js";
import { startViewer } from "../src/viewer/server.js";
import { getWithHeaders as get } from "./fixtures/viewer-fetch.js";

type Handle = Awaited<ReturnType<typeof startViewer>>;
const handles: Handle[] = [];
afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.close();
});

/** Start a viewer on an empty project and remember it for cleanup. */
async function start(host: string, allowedHosts?: string[]): Promise<Handle> {
  const root = await makeTempRoot("viewer-wildcard");
  const handle = await startViewer({ root, host, port: 0, allowedHosts, workflowJourneys: true });
  handles.push(handle);
  return handle;
}

/** First non-internal IPv4 address of this machine, or undefined (some sandboxes have none). */
function lanAddress(): string | undefined {
  for (const infos of Object.values(os.networkInterfaces())) {
    const found = infos?.find((info) => !info.internal && info.family === "IPv4");
    if (found) return found.address;
  }
  return undefined;
}

/** False when `bindHost` is an IPv6 wildcard on a machine without IPv6 (the bind itself would fail). */
async function canBind(bindHost: string): Promise<boolean> {
  return bindHost === "0.0.0.0" || ipv6LoopbackAvailable();
}

/** True when this host can bind and reach `::1`. */
async function ipv6LoopbackAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.listen(0, "::1", () => probe.close(() => resolve(true)));
  });
}

describe.each(["0.0.0.0", "::", "0:0:0:0:0:0:0:0"])("wildcard bind %s - startup", (bindHost) => {
  // On macOS, an IPv6 wildcard and a separate IPv4 listener can share a
  // port. Use the bind's native family so requests cannot reach another test.
  const connectTo = bindHost === "0.0.0.0" ? "127.0.0.1" : "::1";
  const authority = connectTo === "::1" ? "[::1]" : connectTo;
  it("reports the actual bound wildcard address", async () => {
    if (!(await canBind(bindHost))) return;
    const handle = await start(bindHost);
    expect(handle.wildcard).toBe(true);
    expect(handle.allowedHosts).toEqual([]);
    expect(handle.address).toBe(bindHost === "0.0.0.0" ? "0.0.0.0" : "::");
  });

  it("accepts the loopback IP the connection reached", async () => {
    if (!(await canBind(bindHost))) return;
    const handle = await start(bindHost);
    const response = await get(connectTo, handle.port, "/api/pages", { Host: `${authority}:${handle.port}` });
    expect(response.status).toBe(200);
  });

  it("accepts localhost on a loopback connection and rejects it for another loopback spelling", async () => {
    if (!(await canBind(bindHost))) return;
    const handle = await start(bindHost);
    expect((await get(connectTo, handle.port, "/api/pages", { Host: `localhost:${handle.port}` })).status).toBe(200);
    expect((await get(connectTo, handle.port, "/api/pages", { Host: `127.0.0.2:${handle.port}` })).status).toBe(403);
  });

  it.each([
    ["a foreign hostname", (port: number) => `evil.example:${port}`],
    ["the wildcard address", (port: number) => `${bindHost === "0.0.0.0" ? "0.0.0.0" : "[::]"}:${port}`],
    ["another local IP", (port: number) => `192.168.1.10:${port}`],
    ["the right IP on the wrong port", (port: number) => `${authority}:${port + 1}`],
    ["no port", () => authority],
  ])("rejects %s with 403 even for unregistered paths", async (_label, hostFor) => {
    if (!(await canBind(bindHost))) return;
    const handle = await start(bindHost);
    const headers = { Host: hostFor(handle.port) };
    expect((await get(connectTo, handle.port, "/api/pages", headers)).status).toBe(403);
    expect((await get(connectTo, handle.port, "/nope", headers)).status).toBe(403);
  });

  it("applies Origin against the accepted Host and Sec-Fetch-Site as before", async () => {
    if (!(await canBind(bindHost))) return;
    const handle = await start(bindHost);
    const host = `${authority}:${handle.port}`;
    const same = await get(connectTo, handle.port, "/api/pages", { Host: host, Origin: `http://${host}` });
    const otherScheme = await get(connectTo, handle.port, "/api/pages", { Host: host, Origin: `https://${host}` });
    const otherName = await get(connectTo, handle.port, "/api/pages", { Host: host, Origin: `http://localhost:${handle.port}` });
    const crossSite = await get(connectTo, handle.port, "/api/pages", { Host: host, "Sec-Fetch-Site": "cross-site" });
    expect([same.status, otherScheme.status, otherName.status, crossSite.status]).toEqual([200, 403, 403, 403]);
  });
});

describe("wildcard bind :: - IPv4-mapped and IPv6 connections", () => {
  // Darwin permits overlapping IPv4/IPv6 listeners on the same port, making
  // an IPv4 request to this IPv6 bind ambiguous during parallel suites.
  // Mapped normalization remains covered in viewer-host-policy.test.ts there.
  it.skipIf(process.platform === "darwin")("matches an IPv4 Host against the IPv4-mapped local address of a dual-stack bind", async () => {
    if (!(await canBind("::"))) return;
    const handle = await start("::");
    // Node reports ::ffff:127.0.0.1 here; the policy must unwrap it to match Host 127.0.0.1.
    const response = await get("127.0.0.1", handle.port, "/api/pages", { Host: `127.0.0.1:${handle.port}` });
    expect(response.status).toBe(200);
  });

  it("accepts the bracketed IPv6 loopback Host and localhost over ::1", async () => {
    if (!(await ipv6LoopbackAvailable())) return;
    const handle = await start("::");
    expect((await get("::1", handle.port, "/api/pages", { Host: `[::1]:${handle.port}` })).status).toBe(200);
    expect((await get("::1", handle.port, "/api/pages", { Host: `localhost:${handle.port}` })).status).toBe(200);
    expect((await get("::1", handle.port, "/api/pages", { Host: `127.0.0.1:${handle.port}` })).status).toBe(403);
  });
});

describe("wildcard bind - a LAN connection", () => {
  const lan = lanAddress();

  it("accepts the LAN IP, rejects localhost and loopback IPs on that connection", async () => {
    if (lan === undefined) return;
    const handle = await start("0.0.0.0");
    expect((await get(lan, handle.port, "/api/pages", { Host: `${lan}:${handle.port}` })).status).toBe(200);
    expect((await get(lan, handle.port, "/api/pages", { Host: `localhost:${handle.port}` })).status).toBe(403);
    expect((await get(lan, handle.port, "/api/pages", { Host: `127.0.0.1:${handle.port}` })).status).toBe(403);
  });

  it("accepts an allowed name only with a matching Origin", async () => {
    if (lan === undefined) return;
    const handle = await start("0.0.0.0", ["MyMac.local"]);
    const host = `mymac.local:${handle.port}`;
    const ok = await get(lan, handle.port, "/api/pages", { Host: host, Origin: `http://${host}` });
    const mismatched = await get(lan, handle.port, "/api/pages", { Host: host, Origin: `http://${lan}:${handle.port}` });
    expect([ok.status, mismatched.status]).toEqual([200, 403]);
  });
});

describe("wildcard bind - allowed hostnames", () => {
  it("accepts only the listed names, and reports them normalized", async () => {
    const handle = await start("0.0.0.0", ["MyMac.local"]);
    expect(handle.allowedHosts).toEqual(["mymac.local"]);
    const accepted = await get("127.0.0.1", handle.port, "/api/pages", { Host: `mymac.local:${handle.port}` });
    const other = await get("127.0.0.1", handle.port, "/api/pages", { Host: `other.local:${handle.port}` });
    const suffix = await get("127.0.0.1", handle.port, "/api/pages", { Host: `x.mymac.local:${handle.port}` });
    expect([accepted.status, other.status, suffix.status]).toEqual([200, 403, 403]);
  });

  it("requires an allowed name's Origin to be that name with the same scheme and port", async () => {
    const handle = await start("0.0.0.0", ["mymac.local"]);
    const host = `mymac.local:${handle.port}`;
    const origins = [`http://${host}`, `https://${host}`, `http://mymac.local:${handle.port + 1}`, `http://127.0.0.1:${handle.port}`];
    const statuses: number[] = [];
    for (const origin of origins) {
      statuses.push((await get("127.0.0.1", handle.port, "/api/pages", { Host: host, Origin: origin })).status);
    }
    expect(statuses).toEqual([200, 403, 403, 403]);
  });

  it("rejects invalid names before binding", async () => {
    const root = await makeTempRoot("viewer-wildcard-invalid");
    await expect(startViewer({ root, host: "0.0.0.0", port: 0, allowedHosts: ["*.local"] })).rejects.toThrow(/Invalid allowed host/);
  });

  it.each(["127.0.0.1", "::1"])("rejects allowedHosts on the non-wildcard bind %s and leaves nothing listening", async (host) => {
    if (host === "::1" && !(await ipv6LoopbackAvailable())) return;
    const root = await makeTempRoot("viewer-nonwildcard-allowed");
    await expect(startViewer({ root, host, port: 0, allowedHosts: ["mymac.local"] })).rejects.toThrow(/wildcard bind/);
  });
});

describe("wildcard bind - loopback-only features stay off for everyone", () => {
  const WORKFLOW_PATHS = [
    "/api/workflows/build/runs/run-1",
    "/api/workflows/build/runs/run-1/stage/draft/output",
    "/api/workflows/build/runs/run-1/pdf",
  ];

  it.each(WORKFLOW_PATHS)("refuses %s from 127.0.0.1 with loopback_only", async (pathname) => {
    const handle = await start("0.0.0.0");
    const response = await get("127.0.0.1", handle.port, pathname, { Host: `127.0.0.1:${handle.port}` });
    expect(response.status).toBe(403);
    expect(JSON.parse(response.body)).toMatchObject({ error: { code: "loopback_only" } });
  });

  it("does not advertise journeys or enable source comparison through loopback", async () => {
    if (!(await canBind("::"))) return;
    const root = await makeTempRoot("viewer-wildcard-features");
    const handle = await startViewer({ root, host: "::", port: 0, sourceChanges: true, workflowJourneys: true });
    handles.push(handle);
    const headers = { Host: `[::1]:${handle.port}` };
    const runs = JSON.parse((await get("::1", handle.port, "/api/workflow-runs", headers)).body);
    expect(runs).not.toHaveProperty("workflowJourneys");
    expect((await get("::1", handle.port, "/api/source-changes", headers)).status).toBe(404);
    const reviews = JSON.parse((await get("::1", handle.port, "/api/reviews", headers)).body);
    expect(reviews.sourceChanges).toBeUndefined();
  });
});

describe("existing binds are unchanged", () => {
  it("keeps the loopback bind's strict Host list and loopback-only features", async () => {
    const handle = await start("127.0.0.1");
    expect(handle.wildcard).toBe(false);
    const ok = await get("127.0.0.1", handle.port, "/api/pages", { Host: `127.0.0.1:${handle.port}` });
    const alias = await get("127.0.0.1", handle.port, "/api/pages", { Host: `localhost:${handle.port}` });
    const mapped = await get("127.0.0.1", handle.port, "/api/pages", { Host: `[::ffff:127.0.0.1]:${handle.port}` });
    const noPort = await get("127.0.0.1", handle.port, "/api/pages", { Host: "127.0.0.1" });
    expect([ok.status, alias.status, mapped.status, noPort.status]).toEqual([200, 200, 403, 403]);
    const journeys = JSON.parse((await get("127.0.0.1", handle.port, "/api/workflow-runs", { Host: `127.0.0.1:${handle.port}` })).body);
    expect(journeys.workflowJourneys).toBe(true);
  });

  it("keeps a specific-IP bind pinned to that one address", async () => {
    const lan = lanAddress();
    if (lan === undefined) return;
    const handle = await start(lan);
    expect(handle.wildcard).toBe(false);
    expect((await get(lan, handle.port, "/api/pages", { Host: `${lan}:${handle.port}` })).status).toBe(200);
    expect((await get(lan, handle.port, "/api/pages", { Host: `localhost:${handle.port}` })).status).toBe(403);
    const blocked = await get(lan, handle.port, "/api/workflows/build/runs/run-1", { Host: `${lan}:${handle.port}` });
    expect(blocked.status).toBe(403);
    expect(JSON.parse(blocked.body)).toMatchObject({ error: { code: "loopback_only" } });
  });
});
