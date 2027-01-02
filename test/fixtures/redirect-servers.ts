/**
 * Two loopback servers for the redirect tests: an endpoint that answers every
 * request with one redirect, and the target it points to. Both record what
 * they receive, so a test can prove that the target was never contacted.
 */
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";

/** A usable answer for every kind of request, so a followed redirect would succeed. */
const ANSWER = JSON.stringify({
  choices: [{ message: { role: "assistant", content: "{}" }, finish_reason: "stop" }],
  data: [{ index: 0, embedding: [0.5] }],
  message: { content: "{}" },
});

/** The id the endpoint gives each request, which a user may quote in a report. */
export const REQUEST_ID = "req-redirected";

/** Start one server that records the path of each request before it answers. */
async function recordingServer(answer: RequestListener) {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    request.resume();
    request.on("end", () => answer(request, response));
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const close = () => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
  return { requests, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close };
}

/** What the endpoint answers; a test may change it before it sends a request. */
interface RedirectBehavior {
  status: number;
  /** The Location header, or null to leave it out. Defaults to the same path on the target. */
  location?: string | null;
}

/** Start both servers. `endpoint` redirects, `target` would answer. */
export async function redirectServers() {
  const behavior: RedirectBehavior = { status: 307 };
  const target = await recordingServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(ANSWER);
  });
  const endpoint = await recordingServer((request, response) => {
    const location = behavior.location === undefined ? `${target.origin}${request.url}` : behavior.location;
    // The retry header asks the SDK to repeat the request, which a refusal must not do.
    response.writeHead(behavior.status, { "x-should-retry": "true", "x-request-id": REQUEST_ID, ...(location !== null && { Location: location }) });
    response.end("moved");
  }).catch(async (error: unknown) => {
    await target.close();
    throw error;
  });
  const close = async () => { await Promise.all([endpoint.close(), target.close()]); };
  return { behavior, endpoint, target, close };
}

/** The pair of running servers. */
export type RedirectServers = Awaited<ReturnType<typeof redirectServers>>;
