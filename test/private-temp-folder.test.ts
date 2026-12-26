/**
 * @file test/private-temp-folder.test.ts
 * @description An interruption removes every private folder and stops the work in
 * it, and still lets a program that handles the signal itself finish its own way.
 * Each case runs in its own process, which interrupts itself.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { chmod, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { managedTempRoots } from "./fixtures/managed-temp-roots.js";
import { exec } from "./fixtures/run-cli.js";
import { withPrivateTempFolder } from "../src/utils/private-temp-folder.js";
import { withQuiet } from "../src/utils/output.js";

const MODULE = path.resolve(import.meta.dirname, "../src/utils/private-temp-folder.ts");
const PROCESS_TREE = path.resolve(import.meta.dirname, "../src/utils/process-tree.ts");
const roots = managedTempRoots();
afterEach(() => roots.cleanup());

/** Puts a file in `folder` that cannot be removed until its own folder is unlocked. */
const LOCKED = `mkdirSync(folder + "/kept"); writeFileSync(folder + "/kept/copy", ""); chmodSync(folder + "/kept", 0o500);`;

/** A program in the inner folder that says whether it has ended. */
const programThat = (hasEnded: boolean): string => `{ stop: async () => { console.log("stopped"); return ${hasEnded}; }, kill: () => ${hasEnded} }`;

/** Interrupt a process holding two nested folders, after `before` has run in it and `inside` in the inner one, where `program` runs. */
async function interruptNested(before: string, inside = "", program = programThat(true)): Promise<{ output: string; signal?: string; left: string[] }> {
  const temporary = await roots.create("private-temp");
  const script = path.join(await roots.create("private-temp-script"), "run.ts");
  await writeFile(script, `import { withPrivateTempFolder } from ${JSON.stringify(MODULE)};
${before}
await withPrivateTempFolder("llmwiki-outer-", () => withPrivateTempFolder("llmwiki-inner-", (folder, hold) => {
  ${inside}
  hold(${program});
  setInterval(() => {}, 1000);
  process.kill(process.pid, "SIGINT");
  return new Promise(() => {});
}));`);
  const run = await exec(process.execPath, [script], { env: { ...process.env, TMPDIR: temporary } })
    .catch((error: { stdout: string; signal: string }) => error);
  const left = (await readdir(temporary)).filter((name) => name.startsWith("llmwiki-"));
  for (const name of left) await chmod(path.join(temporary, name, "kept"), 0o700).catch(() => undefined);
  return { output: run.stdout, signal: "signal" in run ? run.signal : undefined, left };
}

describe.skipIf(process.platform === "win32")("withPrivateTempFolder when interrupted", () => {
  it("removes both folders, stops the work, and ends as an interrupted program does", async () => {
    expect(await interruptNested("")).toEqual({ output: "stopped\n", signal: "SIGINT", left: [] });
  });

  it.each([["once", "process.once"], ["always", "process.on"]])("leaves the ending to a program that listens %s", async (_name, listen) => {
    const ending = `${listen}("SIGINT", () => { console.log("own ending"); setImmediate(() => setImmediate(() => process.exit(0))); });`;
    expect(await interruptNested(ending)).toEqual({ output: "stopped\nown ending\n", signal: undefined, left: [] });
  });

  it.skipIf(process.getuid?.() === 0)("still ends as an interrupted program does when a folder cannot be removed, and names it", async () => {
    const { output, signal, left } = await interruptNested(`import { chmodSync, mkdirSync, writeFileSync } from "node:fs";`, LOCKED);
    expect(signal).toBe("SIGINT");
    expect(left).toEqual([expect.stringMatching(/^llmwiki-inner-/)]);
    expect(output).toContain(left[0]!);
  });

  it.each([["ends as interrupted", "", "SIGINT"], ["exits in its own handler", `process.once("SIGINT", () => process.exit(0));`, undefined]])("keeps and names the folder of a program that may still run when llmwiki %s", async (_name, before, ending) => {
    const { output, signal, left } = await interruptNested(before, "", programThat(false));
    expect(signal).toBe(ending);
    expect(left).toEqual([expect.stringMatching(/^llmwiki-inner-/)]);
    expect(output).toContain("may still be running");
    expect(output).toContain(left[0]!);
  });

  it("keeps the folder when llmwiki exits at once, because a real program was told to end but not seen to", async () => {
    // It ignores the request to end, so that it is certainly still there when llmwiki exits.
    const before = `import { spawn } from "node:child_process";
import { once } from "node:events";
import { stoppable } from ${JSON.stringify(PROCESS_TREE)};
const stubborn = 'process.on("SIGTERM", () => {}); console.log("up"); setInterval(() => {}, 1000);';
const child = spawn(process.execPath, ["-e", stubborn], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
await once(child.stdout, "data");
process.once("SIGINT", () => process.exit(0));`;
    const { output, left } = await interruptNested(before, "", "stoppable(child)");
    expect(left).toEqual([expect.stringMatching(/^llmwiki-inner-/)]);
    expect(output).toContain(left[0]!);
  });

  it("cleans up before a program's own handler exits at once", async () => {
    expect(await interruptNested(`process.once("SIGINT", () => process.exit(0));`)).toEqual({ output: "stopped\n", signal: undefined, left: [] });
  });
});

it("keeps the folder of a program that may still run, and still gives the result", async () => {
  let folder = "";
  const result = await withQuiet(() => withPrivateTempFolder("llmwiki-running-", async (created, hold) => {
    folder = created;
    await writeFile(path.join(folder, "copy"), "");
    hold({ stop: async () => false, kill: () => false });
    return "read";
  }));
  expect(result).toBe("read");
  expect(await readdir(folder)).toEqual(["copy"]);
  await rm(folder, { recursive: true });
});

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("reports why the work failed even when the folder cannot be removed", async () => {
  let kept = "";
  await expect(withQuiet(() => withPrivateTempFolder("llmwiki-locked-", async (folder) => {
    kept = path.join(folder, "kept");
    await mkdir(kept);
    await writeFile(path.join(kept, "copy"), "");
    await chmod(kept, 0o500);
    throw new Error("the work failed");
  }))).rejects.toThrow("the work failed");
  await chmod(kept, 0o700);
  await rm(path.dirname(kept), { recursive: true });
});
