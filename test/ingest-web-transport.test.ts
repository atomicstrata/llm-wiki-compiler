/**
 * Isolate the web transport from real networks. Supply DNS answers and capture
 * numeric socket destinations, while exercising the production address policy.
 */
import { afterEach, expect, it, spyOn, vi } from "bun:test";
import dns from "node:dns/promises";
import http, { type IncomingMessage, type RequestOptions } from "node:http";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { fetchWebDocument } from "../src/ingest/web-fetch.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Stub only the socket layer and capture requests in the order attempted. */
function captureRequests(respond: (req: EventEmitter, reply: (res: IncomingMessage) => void) => void) {
  const seen: RequestOptions[] = [];
  const get = (options: RequestOptions, reply: (res: IncomingMessage) => void) => {
    seen.push(options);
    const request = new EventEmitter();
    void Promise.resolve().then(() => respond(request, reply));
    return request;
  };
  spyOn(http, "get").mockImplementation(get as typeof http.get);
  return seen;
}

it("uses only the checked public answers, trying the next after a connection failure", async () => {
  const answers = ["192.0.78.9", "192.0.78.17"].map(address => ({ address, family: 4 }));
  const lookup = mockAnswers(answers);
  const seen = captureRequests((req, reply) => {
    if (seen.length === 1) {
      req.emit("error", Object.assign(new Error("unreachable"), { code: "ENETUNREACH" }));
      return;
    }
    reply(Object.assign(Readable.from([Buffer.from("ok")]), { statusCode: 200, headers: {} }) as IncomingMessage);
  });
  const result = await fetchWebDocument("http://blog.example/article", []);
  expect(result.bytes.toString()).toBe("ok");
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(seen.map(request => request.hostname)).toEqual(answers.map(answer => answer.address));
  expect(seen[1].headers).toMatchObject({ Host: "blog.example", Accept: "*/*" });
});

/** Narrow the overloaded lookup to the all-addresses form used by web ingestion. */
function mockAnswers(answers: { address: string; family: number }[]) {
  const resolver: { lookup: (host: string, options: { all: true }) => Promise<typeof answers> } = dns;
  return spyOn(resolver, "lookup").mockResolvedValue(answers);
}

it("refuses the whole DNS answer before connecting if any address is private", async () => {
  mockAnswers(["192.0.78.9", "127.0.0.1"].map(address => ({ address, family: 4 })));
  const seen = captureRequests(() => {});
  await expect(fetchWebDocument("http://mixed.example/", [])).rejects.toThrow(/private address/);
  expect(seen).toHaveLength(0);
});

it("aborts a stalled request at the total deadline", async () => {
  vi.useFakeTimers();
  const started = Promise.withResolvers<void>();
  const seen = captureRequests(() => started.resolve());
  const result = fetchWebDocument("http://192.0.78.9/", []).catch(error => error);
  await started.promise;
  await vi.advanceTimersByTime(29_999);
  expect(seen[0].signal?.aborted).toBe(false);
  await vi.advanceTimersByTime(1);
  expect(await result).toMatchObject({ message: "Web fetch timed out" });
  expect(seen[0].signal?.aborted).toBe(true);
});
