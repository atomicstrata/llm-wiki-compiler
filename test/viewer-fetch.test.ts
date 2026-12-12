/**
 * Header-sensitive viewer requests must use independent TCP connections.
 * These tests bind short-lived servers; pooling sockets across requests can
 * reuse a connection while another test is closing its listener.
 */
import { expect, it } from "bun:test";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { getWithHeaders } from "./fixtures/viewer-fetch.js";

it("opens a fresh connection for each header-sensitive request", async () => {
  let connections = 0;
  const server = http.createServer((_request, response) => response.end("ok"));
  server.on("connection", () => { connections += 1; });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    expect((await getWithHeaders("127.0.0.1", port, "/")).body).toBe("ok");
    expect((await getWithHeaders("127.0.0.1", port, "/")).body).toBe("ok");
    expect(connections).toBe(2);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
