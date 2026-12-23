/**
 * Guard the optional Converse installation boundary in source and built output.
 * Missing protocol packages must not prevent CLI/SDK startup, and selecting
 * Converse must give installation guidance without entering the retry loop.
 *
 * Each case runs in a child `bun` whose loader plugin makes the named
 * packages fail to load — a genuinely missing install, rather than a mocked
 * module, so the production import path is what fails.
 */
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "bun:test";
import { CLI, SDK } from "./fixtures/built-dist.js";

const exec = promisify(execFile);
const packages = ["@aws-sdk/client-bedrock-runtime", "@smithy/node-http-handler"];
// A file URL's `.pathname` is `/D:/...` on Windows, which is not a path; fileURLToPath gives the native one.
const LLM_MODULE = fileURLToPath(new URL("../src/utils/llm.js", import.meta.url));

/** Which loaded files the plugin looks at: the two scoped package families, under either path separator. */
const DENY_FILTER_SOURCE = String.raw`node_modules[\\/]@(aws-sdk|smithy)[\\/]`;

/** The denied package a loaded file belongs to, whichever separator its path uses; undefined for any other file. Runs inside the child. */
function deniedPackage(file: string, denied: Iterable<string>): string | undefined {
  const posix = file.replaceAll("\\", "/");
  return [...denied].find((pkg) => posix.includes("/node_modules/" + pkg + "/"));
}

/** Script prelude that counts and refuses every load of the `denied` packages. */
function denyLoading(denied: string[]): string {
  return `
    globalThis.deniedLoads = [];
    const denied = new Set(${JSON.stringify(denied)});
    const deniedPackage = ${deniedPackage.toString()};
    Bun.plugin({ name: "deny-converse", setup(build) {
      build.onLoad({ filter: new RegExp(${JSON.stringify(DENY_FILTER_SOURCE)}) }, (args) => {
        const name = deniedPackage(args.path, denied);
        if (!name) return undefined;
        globalThis.deniedLoads.push(name);
        throw new Error("Cannot find package " + name);
      });
    } });
  `;
}

describe("the denial plugin matches under both path separators", () => {
  const filter = new RegExp(DENY_FILTER_SOURCE);
  const posixFile = "/repo/node_modules/@aws-sdk/client-bedrock-runtime/dist/index.js";
  const windowsFile = String.raw`D:\repo\node_modules\@aws-sdk\client-bedrock-runtime\dist\index.js`;

  it("selects and names a denied package for a POSIX and a Windows path", () => {
    for (const file of [posixFile, windowsFile]) {
      expect(filter.test(file)).toBe(true);
      expect(deniedPackage(file, new Set(packages))).toBe("@aws-sdk/client-bedrock-runtime");
    }
  });

  it("leaves other packages, other scopes and non-package paths alone", () => {
    const others = [
      "/repo/node_modules/@aws-sdk/other-package/dist/index.js", String.raw`D:\repo\node_modules\@smithy\other\index.js`,
      "/repo/node_modules/left-pad/index.js", String.raw`D:\repo\src\@aws-sdk\client-bedrock-runtime\index.js`,
    ];
    for (const file of others) expect(deniedPackage(file, new Set(packages))).toBeUndefined();
  });
});

it("starts the built CLI and SDKs without loading optional Converse packages", async () => {
  const script = `${denyLoading(packages)}
    await import(${JSON.stringify(SDK)});
    await import("@atomicstrata/llmwiki-core");
    // The CLI loads a command's code only when it runs, so load every command.
    for (const chunk of require("node:fs").readdirSync("dist/cli-chunks")) {
      if (chunk.endsWith(".js")) await import("./dist/cli-chunks/" + chunk);
    }
    process.argv = [process.execPath, ${JSON.stringify(CLI)}, "--help"];
    await import(${JSON.stringify(CLI)});
    if (globalThis.deniedLoads.length) throw new Error("Unexpected Converse dependency load");
  `;
  const result = await exec(process.execPath, ["--eval", script], {
    env: { ...process.env, LLMWIKI_PROVIDER: "offline" },
  });
  expect(result.stdout).toContain("Usage:");
});

it.each(packages)("reports missing %s only when Converse is used", async (missing) => {
  const script = `${denyLoading([missing])}
    const { callClaude } = await import(${JSON.stringify(LLM_MODULE)});
    const loadsAtImport = globalThis.deniedLoads.length;
    const modes = [{}, { stream: true }, { tools: [{ name: "extract", description: "Extract", input_schema: {} }] }];
    const results = [];
    for (const mode of modes) {
      globalThis.deniedLoads = [];
      const error = await callClaude({ system: "Test", messages: [], ...mode }).then(() => null, (e) => e);
      results.push({ message: error?.message, nonRetryable: error?.nonRetryable, loads: globalThis.deniedLoads.length });
    }
    console.log(JSON.stringify({ loadsAtImport, results }));
  `;
  const { stdout } = await exec(process.execPath, ["--eval", script], {
    env: {
      ...process.env,
      LLMWIKI_PROVIDER: "converse",
      LLMWIKI_MODEL: "test-model",
      LLMWIKI_CONVERSE_BASE_URL: "http://127.0.0.1:1",
      LLMWIKI_CONVERSE_API_KEY: "test-secret",
    },
  });
  const report = JSON.parse(stdout.trim().split("\n").at(-1)!);
  expect(report.loadsAtImport).toBe(0);
  for (const result of report.results) {
    expect(result.message).toContain("npm install @aws-sdk/client-bedrock-runtime @smithy/node-http-handler");
    expect(result.nonRetryable).toBe(true);
    expect(result.loads).toBe(1);
  }
});
