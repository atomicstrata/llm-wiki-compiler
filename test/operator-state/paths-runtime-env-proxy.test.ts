/**
 * @file test/operator-state/paths-runtime-env-proxy.test.ts
 * @description Bun on Windows reports `util.types.isProxy(process.env)` as true. A missing `env` must still
 * resolve from that runtime-owned environment (operator roots and TAP), while every caller-supplied proxy,
 * including `process.env` passed explicitly, keeps its fixed rejection. The runtime quirk is simulated by
 * answering true for `process.env` alone; this is not a Windows runner.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { resolveLlmwikiOperatorRoots, type LlmwikiOperatorRootInputs } from "../../src/operator-state/paths.js";
import { resolveTapPaths } from "../../src/profile/templates/taps/paths.js";
import { restoreEnv, stubEnv } from "../stubs.js";

// Copy the real module first: vi.mock patches it in place. Bun keeps the mock for the process, so the quirk is opt-in.
const realUtil = { ...(await import("node:util")) };
let processEnvReportsAsProxy = false;

vi.mock("node:util", () => ({
  ...realUtil,
  types: { ...realUtil.types, isProxy: (value: unknown) => (processEnvReportsAsProxy && value === process.env) || realUtil.types.isProxy(value) },
}));

const ROOT_INPUT_ERROR = "operator root inputs are invalid or unreadable";
const DEFAULT_ENV = { XDG_CONFIG_HOME: "/xdg/config", XDG_CACHE_HOME: "/xdg/cache" };

beforeEach(() => {
  for (const [name, value] of Object.entries(DEFAULT_ENV)) stubEnv(name, value);
  processEnvReportsAsProxy = true;
});
afterEach(() => {
  processEnvReportsAsProxy = false;
  restoreEnv();
});

function failureOf(inputs: LlmwikiOperatorRootInputs): unknown {
  try { resolveLlmwikiOperatorRoots(inputs); } catch (error) { return error; }
  throw new Error("expected resolution to fail");
}

describe("a runtime-owned process.env that reports as a proxy", () => {
  it("resolves default operator roots and TAP paths from it", () => {
    expect(resolveLlmwikiOperatorRoots({ platform: "linux" })).toEqual({ verification: "unverified", configRoot: "/xdg/config/llmwiki", cacheRoot: "/xdg/cache/llmwiki" });
    expect(typeof resolveLlmwikiOperatorRoots().configRoot).toBe("string");
    expect(Object.values(resolveTapPaths()).every((value) => typeof value === "string")).toBe(true);
  });

  it("still rejects process.env supplied by the caller, as it would any proxy", () => {
    expect((failureOf({ env: process.env, platform: "linux" }) as Error).message).toBe(ROOT_INPUT_ERROR);
  });

  it("still resolves from a caller's plain copy and keeps rejecting revoked and transparent proxies", () => {
    expect(resolveLlmwikiOperatorRoots({ env: { ...process.env }, platform: "linux" }).configRoot).toBe("/xdg/config/llmwiki");
    const revoked = Proxy.revocable({}, {});
    revoked.revoke();
    for (const env of [revoked.proxy, new Proxy({ ...DEFAULT_ENV }, {})]) {
      expect(failureOf({ env: env as NodeJS.ProcessEnv, platform: "linux" })).toMatchObject({ name: "OperatorRootInputError", message: ROOT_INPUT_ERROR });
    }
  });
});
