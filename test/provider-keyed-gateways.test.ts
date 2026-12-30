/**
 * What every gateway that takes one API key has in common: it needs its own
 * nonblank key, says exactly which variable is missing, and gets the trimmed key.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { PROVIDER_MODELS } from "../src/utils/constants.js";
import { buildProvider } from "../src/utils/provider.js";
import { restoreEnv, stubEnv } from "./stubs.js";

afterEach(restoreEnv);

describe.each([
  ["runcrate", "Runcrate", "RUNCRATE_API_KEY"],
  ["morse", "Morse", "MORSE_API_KEY"],
  ["worldrouter", "WorldRouter", "WORLDROUTER_API_KEY"],
  ["nodecode", "Nodecode", "NODECODE_API_KEY"],
  ["atlara", "Atlara", "ATLARA_API_KEY"],
  ["hopscotch", "Hopscotch", "HOPSCOTCH_API_KEY"],
  ["trustedrouter", "TrustedRouter", "TRUSTEDROUTER_API_KEY"],
  ["straitly", "Straitly", "STRAITLY_API_KEY"],
  ["sidehop", "Sidehop", "SIDEHOP_API_KEY"],
])("the %s gateway", (name, label, keyVar) => {
  it.each([undefined, "", " "])("names the missing key when it is %j", (key) => {
    stubEnv(keyVar, key);
    expect(() => buildProvider(name)).toThrow(new Error(
      `${label} provider requires ${keyVar} environment variable.\n  Set it with: export ${keyVar}=your_key`,
    ));
  });

  it("gets the trimmed key and the chosen or default model", () => {
    stubEnv(keyVar, " test-key ");
    stubEnv("LLMWIKI_MODEL", undefined);
    const provider = buildProvider(name);
    expect(provider.constructor.name).toBe(`${label}Provider`);
    expect(Reflect.get(Reflect.get(provider, "client"), "apiKey")).toBe("test-key");
    expect(Reflect.get(provider, "model")).toBe(PROVIDER_MODELS[name]);
    stubEnv("LLMWIKI_MODEL", "other/model");
    expect(Reflect.get(buildProvider(name), "model")).toBe("other/model");
  });
});

it.each(["constructor", "toString", "unknown"])("refuses the provider name %s", (name) => {
  expect(() => buildProvider(name)).toThrow(`Unhandled provider: ${name}`);
});
