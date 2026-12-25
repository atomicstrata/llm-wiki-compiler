/**
 * @file Verify the credential and destination together at the HTTP boundary.
 * OpenAI-compatible clients can inherit the OpenAI key or URL if a provider
 * omits its own. Supply both competing defaults and intercept every request.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { getProvider } from "../src/utils/provider.js";
import { restoreEnv, restoreGlobals, stubEnv, stubGlobal } from "./stubs.js";

/** Independent expectations: changing a production endpoint must not update the test. */
const gateways = [
  ["minimax", "MINIMAX_API_KEY", "https://api.minimax.io/v1"],
  ["copilot", "GITHUB_TOKEN", "https://api.githubcopilot.com"],
  ["orcarouter", "ORCAROUTER_API_KEY", "https://api.orcarouter.ai/v1"],
  ["atlascloud", "ATLASCLOUD_API_KEY", "https://api.atlascloud.ai/v1"],
  ["runcrate", "RUNCRATE_API_KEY", "https://api.runcrate.ai/v1"],
  ["morse", "MORSE_API_KEY", "https://inference.trymorse.ai/v1"],
  ["nodecode", "NODECODE_API_KEY", "https://api.nodecode.ai/v1"],
  ["atlara", "ATLARA_API_KEY", "https://api.atlara.ai/v1"],
  ["hopscotch", "HOPSCOTCH_API_KEY", "https://api.hopscotchlabs.ai/v1"],
  ["trustedrouter", "TRUSTEDROUTER_API_KEY", "https://api.trustedrouter.com/v1"],
] as const;

describe("OpenAI-compatible chat credential isolation", () => {
  afterEach(() => { restoreGlobals(); restoreEnv(); });

  it.each(gateways)("%s sends only its own key to its own endpoint", async (provider, key, endpoint) => {
    stubEnv("LLMWIKI_PROVIDER", provider);
    stubEnv("OPENAI_API_KEY", "unrelated-openai-key");
    stubEnv("OPENAI_BASE_URL", "https://openai.invalid/v1");
    stubEnv("ATLASCLOUD_BASE_URL", undefined);
    stubEnv("ATLAS_CLOUD_BASE_URL", undefined);
    for (const [, variable] of gateways) stubEnv(variable, `test-${variable}`);

    const requests: unknown[] = [];
    stubGlobal("fetch", async (url: string, init: RequestInit) => {
      requests.push([String(url), new Headers(init.headers).get("authorization")]);
      return Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
    });

    await getProvider().complete("Reply briefly", [{ role: "user", content: "Hello" }], 16);
    expect(requests).toEqual([[`${endpoint}/chat/completions`, `Bearer test-${key}`]]);
  });
});
