/**
 * @file test/fixtures/idle-child.ts
 * @description A portable long-lived child process for liveness tests: it runs the current runtime itself (no
 * `sleep` binary, which Windows lacks) and idles until killed. Also plants a raw lock leaf for those tests.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { LLMWIKI_DIR } from "../../src/utils/constants.js";

const IDLE_FOREVER = "setInterval(() => {}, 1000)";

/** Start an idle child and wait until it is definitely a live, separate process. */
export async function startIdleChild(): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["-e", IDLE_FOREVER], { stdio: "ignore" });
  if (child.pid === undefined || child.pid === process.pid) throw new Error("the idle child did not start");
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", () => resolve());
    child.once("error", reject);
  });
  return child;
}

/** Plant `.llmwiki/lock` under `root` with raw `content` as the leaf. */
export async function plantLockLeaf(root: string, content: string): Promise<void> {
  const lockPath = path.join(root, LLMWIKI_DIR, "lock");
  await mkdir(path.dirname(lockPath), { recursive: true });
  await writeFile(lockPath, content, "utf-8");
}
