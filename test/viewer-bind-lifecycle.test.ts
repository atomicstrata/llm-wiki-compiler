/**
 * SDK bind regressions for the viewer's actual listener lifecycle.
 * Empty hosts use the OS wildcard default, while invalid allowed-host
 * combinations must close the listener they created before rejecting.
 */
import { afterEach, expect, it, spyOn } from "bun:test";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { startViewer } from "../src/viewer/server.js";
import { makeTempRoot } from "./fixtures/temp-root.js";
import { getWithHeaders } from "./fixtures/viewer-fetch.js";

const servers: http.Server[] = [];
let createSpy: ReturnType<typeof spyOn> | undefined;

afterEach(async () => {
  createSpy?.mockRestore();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

it("serves the SDK's OS-default wildcard bind when host is empty", async () => {
  const root = await makeTempRoot("viewer-empty-host");
  const viewer = await startViewer({ root, host: "", port: 0 });
  try {
    const address = viewer.address === "::" ? "::1" : "127.0.0.1";
    const host = address === "::1" ? `[::1]:${viewer.port}` : `${address}:${viewer.port}`;
    expect(viewer.wildcard).toBe(true);
    expect((await getWithHeaders(address, viewer.port, "/api/pages", { Host: host })).status).toBe(200);
  } finally {
    await viewer.close();
  }
});

it("releases the actual bound port when allowedHosts rejects a non-wildcard bind", async () => {
  const original = http.createServer;
  let boundPort = 0;
  const captureServer = ((...args: unknown[]) => {
    const server: http.Server = Reflect.apply(original, http, args);
    servers.push(server);
    server.once("listening", () => { boundPort = (server.address() as AddressInfo).port; });
    return server;
  }) as typeof http.createServer;
  createSpy = spyOn(http, "createServer").mockImplementation(captureServer);
  const root = await makeTempRoot("viewer-rejected-bind");
  await expect(startViewer({ root, host: "127.0.0.1", port: 0, allowedHosts: ["mymac.local"] })).rejects.toThrow(/wildcard bind/);
  expect(boundPort).toBeGreaterThan(0);
  expect(servers[0].listening).toBe(false);
  const probe = original();
  servers.push(probe);
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(boundPort, "127.0.0.1", resolve);
  });
});
