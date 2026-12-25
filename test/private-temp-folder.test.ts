/**
 * @file test/private-temp-folder.test.ts
 * @description An interruption removes every private folder and stops the work in
 * it, and still lets a program that handles the signal itself finish its own way.
 * Each case runs in its own process, which interrupts itself.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { managedTempRoots } from "./fixtures/managed-temp-roots.js";
import { exec } from "./fixtures/run-cli.js";

const MODULE = path.resolve(import.meta.dirname, "../src/utils/private-temp-folder.ts");
const roots = managedTempRoots();
afterEach(() => roots.cleanup());

/** Interrupt a process holding two nested folders, after `before` has run in it. */
async function interruptNested(before: string): Promise<{ output: string; signal?: string; left: string[] }> {
  const temporary = await roots.create("private-temp");
  const script = path.join(await roots.create("private-temp-script"), "run.ts");
  await writeFile(script, `import { withPrivateTempFolder } from ${JSON.stringify(MODULE)};
${before}
await withPrivateTempFolder("llmwiki-outer-", () => withPrivateTempFolder("llmwiki-inner-", (_folder, interrupted) => {
  interrupted.addEventListener("abort", () => console.log("stopped"));
  setInterval(() => {}, 1000);
  process.kill(process.pid, "SIGINT");
  return new Promise(() => {});
}));`);
  const run = await exec(process.execPath, [script], { env: { ...process.env, TMPDIR: temporary } })
    .catch((error: { stdout: string; signal: string }) => error);
  return { output: run.stdout, signal: "signal" in run ? run.signal : undefined, left: (await readdir(temporary)).filter((name) => name.startsWith("llmwiki-")) };
}

describe.skipIf(process.platform === "win32")("withPrivateTempFolder when interrupted", () => {
  it("removes both folders, stops the work, and ends as an interrupted program does", async () => {
    expect(await interruptNested("")).toEqual({ output: "stopped\n", signal: "SIGINT", left: [] });
  });

  it.each([["once", "process.once"], ["always", "process.on"]])("leaves the ending to a program that listens %s", async (_name, listen) => {
    const ending = `${listen}("SIGINT", () => { console.log("own ending"); setImmediate(() => setImmediate(() => process.exit(0))); });`;
    expect(await interruptNested(ending)).toEqual({ output: "stopped\nown ending\n", signal: undefined, left: [] });
  });

  it("cleans up before a program's own handler exits at once", async () => {
    expect(await interruptNested(`process.once("SIGINT", () => process.exit(0));`)).toEqual({ output: "stopped\n", signal: undefined, left: [] });
  });
});
