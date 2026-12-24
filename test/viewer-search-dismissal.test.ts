/**
 * Header search dismissal: an open (or about-to-open) results list closes on
 * Escape, an outside pointer press or focus leaving the search control,
 * while the typed query, focus and route stay put — and a search that was
 * still waiting on its debounce or response when dismissed never reopens it.
 *
 * Deterministic by construction: the debounce runs on a manual clock swapped
 * into the JSDOM window after boot (the module resolves `setTimeout` at call
 * time), and every `/api/search` response is a deferred promise the test
 * settles explicitly with an in-memory response, so the whole request chain
 * runs on microtasks and `drainMicrotasks` (no real-time delay) is a complete
 * barrier for it. Each stale-response case has an undismissed control that
 * does open the list, so a "stayed hidden" result is not vacuous. Only the
 * shared fixture's mount bootstrap (`mountViewerDom`) waits on real time;
 * no assertion about a search response does.
 */

import { describe, expect, it } from "bun:test";
import type { JSDOM } from "jsdom";
import { jsonResponse, mountViewerDom, type FetchResponder } from "./fixtures/viewer-jsdom.js";

const DEBOUNCE_MS = 200;
const HIT = { results: [{ id: "concepts/alpha", pageDirectory: "concepts", title: "Alpha", snippet: "a" }] };

/** A response with its body already in memory: `json()` settles on a microtask, never a stream read. */
function inMemoryResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as unknown as Response;
}

/**
 * Completion barrier for a settled request chain: Node runs `setImmediate`
 * callbacks only once the microtask queue is empty, so every continuation of
 * that chain (fetch, `json()`, render, `finally`) has run by then.
 */
function drainMicrotasks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** A manual replacement for the window's timers; `advance` runs every timer that has come due. */
function installManualClock(win: JSDOM["window"]): { advance(ms: number): void } {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  const target = win as unknown as Record<string, unknown>;
  target.setTimeout = (run: () => void, ms = 0) => {
    timers.set(nextId, { at: now + ms, run });
    return nextId++;
  };
  target.clearTimeout = (id: number) => void timers.delete(id);
  return {
    advance(ms) {
      now += ms;
      for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.run();
      }
    },
  };
}

/** Mount with every search response deferred until `settle(index, response)`. */
async function mountSearch() {
  const pending: Array<(response: Response) => void> = [];
  const responder: FetchResponder = (url) => {
    if (url.endsWith("/api/pages")) return jsonResponse({ project: { title: "demo" }, counts: {}, recentPages: [], pages: [] });
    if (url.endsWith("/api/health")) return jsonResponse({ lint: null });
    if (url.includes("/api/search")) return new Promise<Response>((resolve) => pending.push(resolve));
    return null;
  };
  const { dom, fetchMock } = await mountViewerDom(responder);
  const clock = installManualClock(dom.window);
  const doc = dom.window.document;
  const input = doc.querySelector("[data-search-input]") as HTMLInputElement;
  const results = doc.querySelector("[data-search-results]") as HTMLElement;
  const searches = () => fetchMock.mock.calls.map((call) => String(call[0])).filter((url) => url.includes("/api/search"));
  const type = (value: string) => {
    input.focus();
    input.value = value;
    input.dispatchEvent(new dom.window.Event("input"));
  };
  const settle = async (index: number, response: Response) => {
    pending[index](response);
    await drainMicrotasks();
  };
  const press = (target: Element, key: string) => {
    const event = new dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };
  return { dom, doc, input, results, clock, searches, type, settle, press };
}

/** Mount, type "alpha", let the debounce fire and the response render: the list is open. */
async function mountWithOpenResults() {
  const view = await mountSearch();
  view.type("alpha");
  view.clock.advance(DEBOUNCE_MS);
  await view.settle(0, inMemoryResponse(200, HIT));
  expect(view.results.hidden).toBe(false);
  return view;
}

describe("search dismissal keeps the query", () => {
  it("Escape in the field closes the list, keeps value, focus and route", async () => {
    const { dom, doc, input, results, press } = await mountWithOpenResults();
    const hash = dom.window.location.hash;
    const escape = press(input, "Escape");
    expect(escape.defaultPrevented).toBe(true);
    expect(results.hidden).toBe(true);
    expect(input.value).toBe("alpha");
    expect(doc.activeElement).toBe(input);
    expect(dom.window.location.hash).toBe(hash);
  });

  it("leaves a second Escape to the browser's own clear", async () => {
    const { input, press } = await mountWithOpenResults();
    press(input, "Escape");
    expect(press(input, "Escape").defaultPrevented).toBe(false);
  });

  it("Escape on a result returns focus to the field and closes the list", async () => {
    const { doc, input, results, press } = await mountWithOpenResults();
    const link = results.querySelector("a[data-search-result]") as HTMLAnchorElement;
    link.focus();
    press(link, "Escape");
    expect(doc.activeElement).toBe(input);
    expect(results.hidden).toBe(true);
    expect(input.value).toBe("alpha");
  });

  it("a pointer press outside closes the list; one on a result does not", async () => {
    const { dom, doc, input, results } = await mountWithOpenResults();
    const pointerdown = () => new dom.window.MouseEvent("pointerdown", { bubbles: true });
    results.querySelector("a[data-search-result]")!.dispatchEvent(pointerdown());
    expect(results.hidden).toBe(false);
    doc.querySelector(".app-title")!.dispatchEvent(pointerdown());
    expect(results.hidden).toBe(true);
    expect(input.value).toBe("alpha");
  });

  it("focus leaving the search control closes the list; moving to a result does not", async () => {
    const { dom, doc, input, results } = await mountWithOpenResults();
    const leave = (to: Element) => input.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true, relatedTarget: to }));
    leave(results.querySelector("a[data-search-result]")!);
    expect(results.hidden).toBe(false);
    leave(doc.querySelector(".github-link")!);
    expect(results.hidden).toBe(true);
    expect(input.value).toBe("alpha");
  });
});

describe("a dismissed search stays dismissed", () => {
  it("cancels a pending debounce: no request is ever sent", async () => {
    const { input, results, clock, searches, type, press } = await mountSearch();
    type("alpha");
    expect(press(input, "Escape").defaultPrevented).toBe(true);
    clock.advance(DEBOUNCE_MS * 5);
    expect(searches()).toEqual([]);
    expect(results.hidden).toBe(true);
    expect(input.value).toBe("alpha");
  });

  it("control: an undismissed in-flight success and failure open the list", async () => {
    const view = await mountSearch();
    view.type("alpha");
    view.clock.advance(DEBOUNCE_MS);
    await view.settle(0, inMemoryResponse(200, HIT));
    expect(view.results.querySelectorAll("a[data-search-result]")).toHaveLength(1);
    view.type("beta");
    view.clock.advance(DEBOUNCE_MS);
    await view.settle(1, inMemoryResponse(500, {}));
    expect(view.results.hidden).toBe(false);
    expect(view.results.textContent).toContain("Search failed");
  });

  it("discards an in-flight success that lands after dismissal", async () => {
    const { input, results, clock, searches, type, settle, press } = await mountSearch();
    type("alpha");
    clock.advance(DEBOUNCE_MS);
    expect(searches()).toHaveLength(1);
    press(input, "Escape");
    await settle(0, inMemoryResponse(200, HIT));
    expect(results.hidden).toBe(true);
    expect(results.children).toHaveLength(0);
  });

  it("discards an in-flight failure that lands after dismissal", async () => {
    const { dom, doc, results, clock, type, settle } = await mountSearch();
    type("alpha");
    clock.advance(DEBOUNCE_MS);
    doc.querySelector(".app-title")!.dispatchEvent(new dom.window.MouseEvent("pointerdown", { bubbles: true }));
    await settle(0, inMemoryResponse(500, {}));
    expect(results.hidden).toBe(true);
    expect(results.textContent).not.toContain("Search failed");
  });
});
