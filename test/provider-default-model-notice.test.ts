/**
 * Tests for the notice printed when a gateway's default model is used.
 * Drives the public provider factory and reads what reaches the console.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn, type Mock } from "bun:test";
import { resetDefaultModelWarnings } from "../src/providers/default-model-notice.js";
import { PROVIDER_MODELS } from "../src/utils/constants.js";
import * as output from "../src/utils/output.js";
import { getProvider } from "../src/utils/provider.js";

const ENV_NAMES = ["LLMWIKI_PROVIDER", "LLMWIKI_MODEL", "MORSE_API_KEY", "NODECODE_API_KEY"] as const;
const WARNED = [
  { name: "morse", keyName: "MORSE_API_KEY", nature: "an uncensored variant" },
  { name: "nodecode", keyName: "NODECODE_API_KEY", nature: "abliterated version of DeepSeek V4.1 Flash" },
] as const;

let saved: Array<[string, string | undefined]>;
let log: Mock<typeof console.log>;

function printed(): string {
  return log.mock.calls.map((call) => call.join(" ")).join("\n");
}

function select(name: string, keyName: string): void {
  process.env.LLMWIKI_PROVIDER = name;
  process.env[keyName] = "test-key";
}

beforeEach(() => {
  saved = ENV_NAMES.map((name) => [name, process.env[name]]);
  for (const name of ENV_NAMES) delete process.env[name];
  resetDefaultModelWarnings();
  log = spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  log.mockRestore();
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe.each(WARNED)("default model notice for $name", ({ name, keyName, nature }) => {
  it("names the default model and its nature when LLMWIKI_MODEL is unset", () => {
    select(name, keyName);
    getProvider();
    expect(printed()).toContain(`No model set for ${name}; using the default ${PROVIDER_MODELS[name]}`);
    expect(printed()).toContain(nature);
    expect(printed()).toContain("Set LLMWIKI_MODEL to choose a model explicitly");
  });

  it("says nothing when the model is set, even to the default", () => {
    select(name, keyName);
    process.env.LLMWIKI_MODEL = PROVIDER_MODELS[name];
    getProvider();
    expect(printed()).toBe("");
  });

  it("says nothing when the key is missing, and still warns on the first build with one", () => {
    select(name, keyName);
    process.env[keyName] = " ";
    expect(() => getProvider()).toThrow(keyName);
    expect(printed()).toBe("");
    process.env[keyName] = "test-key";
    getProvider();
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("warns once however often the provider is built", () => {
    select(name, keyName);
    getProvider();
    getProvider();
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("stays silent while quiet and still warns on the next loud build", () => {
    select(name, keyName);
    output.withQuiet(() => getProvider());
    expect(printed()).toBe("");
    getProvider();
    expect(printed()).toContain(`No model set for ${name}`);
  });
});
