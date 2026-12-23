/**
 * @file test/products/keyless-gate.test.ts
 * @description The keyless gate's DEMONSTRATING PAIR (P5c §6 / D87 hardened):
 * the credential-escape routes `scripts/test-keyless.sh` closes are witnessed
 * at the mechanism it guards — a planted token-bearing Claude settings file
 * IS read when its override variable points at it, and is NOT read under the
 * script's environment (override unset, HOME fresh and empty). A gate whose
 * guard was never seen to block anything is a gate on trust.
 */

import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { readClaudeSettingsEnv } from "../../src/utils/claude-settings-reader.js";
import { pathWith, posixShell } from "../fixtures/posix-shell.js";

/** A path spelled with forward slashes, which the MSYS shell accepts on Windows and which is unchanged on POSIX. */
const slash = (file: string): string => file.split(path.sep).join("/");

/** The few host variables a process needs to start (Windows: SystemRoot and the temp directories); never a credential. */
function hostHousekeeping(): Record<string, string> {
  return Object.fromEntries(["SystemRoot", "TEMP", "TMP"].flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]!]])));
}

describe("the keyless gate's settings escape is real, and the script's env closes it", () => {
  it("a planted settings file IS read via the override — and NOT read once the override is unset with a fresh HOME", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "keyless-gate-"));
    const planted = path.join(dir, "settings.json");
    await writeFile(planted, JSON.stringify({ env: { ANTHROPIC_API_KEY: "planted-key" } }), "utf8");
    // ESCAPE DEMONSTRATED: with the override set, the planted key leaks in.
    const leaked = readClaudeSettingsEnv({ LLMWIKI_CLAUDE_SETTINGS_PATH: planted } as NodeJS.ProcessEnv);
    expect(leaked?.ANTHROPIC_API_KEY).toBe("planted-key");
    // GUARD DEMONSTRATED: the script's environment — no override, a fresh
    // empty HOME — reaches no settings file at all. `os.homedir()` honors
    // process.env.HOME on POSIX, so the env is MUTATED (and restored): a
    // hand-built env object never reaches the reader's homedir fallback.
    const freshHome = await mkdtemp(path.join(tmpdir(), "keyless-home-"));
    // Windows resolves the home directory from USERPROFILE, so both are pointed at the fresh directory and restored.
    const prior = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    try {
      process.env.HOME = freshHome;
      process.env.USERPROFILE = freshHome;
      const blocked = readClaudeSettingsEnv({ HOME: freshHome, USERPROFILE: freshHome } as NodeJS.ProcessEnv);
      expect(blocked).toBeUndefined();
    } finally {
      for (const [name, value] of Object.entries(prior)) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
      }
    }
  });

  it("the SCRIPT behaves: it refuses beside a .env, and its child sees none of the nine routes", async () => {
    const { mkdir, chmod, rm } = await import("node:fs/promises");
    // SYNCHRONOUS spawns: Bun's async child_process.execFile adds the parent's PATH directories (the real `npm`'s)
    // AHEAD of the given PATH, so the stub could not be proven first; the sync spawn passes PATH exactly.
    const { execFileSync } = await import("node:child_process");
    const run = (command: string, args: string[], options: { cwd: string; env: Record<string, string> }): string =>
      execFileSync(command, args, { ...options, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const { shell, toolDirs } = posixShell("bash");
    const scriptPath = path.join(process.cwd(), "scripts", "test-keyless.sh");
    const stage = await mkdtemp(path.join(tmpdir(), "keyless-behave-"));
    // A stub npm records the child environment instead of testing; forward slashes are valid inside the MSYS shell on Windows.
    const stubBin = path.join(stage, "bin");
    await mkdir(stubBin, { recursive: true });
    const envDump = path.join(stage, "child-env.txt");
    const stub = path.join(stubBin, "npm");
    await writeFile(stub, `#!/usr/bin/env bash\nprintf 'STUB-NPM-RAN\\n' > ${JSON.stringify(slash(envDump))}\nenv >> ${JSON.stringify(slash(envDump))}\nexit 0\n`, "utf8");
    await chmod(stub, 0o755);
    // MINIMAL environment: the stub bin FIRST and only the shell's own tool directories after it, so the real `npm` is not
    // on PATH at all and cannot run `npm test`; the host's real environment (and its secrets) is not passed through.
    const hostileEnv = {
      ...hostHousekeeping(), PATH: pathWith([stubBin, ...toolDirs], undefined), TMPDIR: slash(stage),
      ANTHROPIC_API_KEY: "k", CLAUDE_API_KEY: "k", ANTHROPIC_AUTH_TOKEN: "k",
      OPENAI_API_KEY: "k", MINIMAX_API_KEY: "k", GITHUB_TOKEN: "k",
      LLMWIKI_PROVIDER: "openai", LLMWIKI_CLAUDE_SETTINGS_PATH: "/nope", LLMWIKI_PROVIDER_INVOCATION_MODULE: "/nope",
    };
    // The stub is demonstrably the `npm` the script resolves, and it is the stub's own file.
    const resolvedNpm = run(shell, ["-c", "command -v npm"], { cwd: stage, env: hostileEnv }).trim();
    expect(resolvedNpm.replace(/\\/gu, "/").endsWith(`${path.basename(stage)}/bin/npm`)).toBe(true);
    // BESIDE a .env the gate REFUSES outright (exit 2) — behavior, not text.
    await writeFile(path.join(stage, ".env"), "ANTHROPIC_API_KEY=leak\n", "utf8");
    const refusedStatus = (() => {
      try { run(shell, [slash(scriptPath)], { cwd: stage, env: hostileEnv }); return 0; } catch (error) { return (error as { status?: number }).status; }
    })();
    expect(refusedStatus).toBe(2);
    // Without the .env the child runs — and sees NONE of the nine routes.
    await rm(path.join(stage, ".env"));
    run(shell, [slash(scriptPath)], { cwd: stage, env: hostileEnv });
    const childEnv = await readFile(envDump, "utf8");
    expect(childEnv.startsWith("STUB-NPM-RAN\n")).toBe(true); // the stub ran, not a real `npm test`
    for (const route of ["ANTHROPIC_API_KEY", "CLAUDE_API_KEY", "ANTHROPIC_AUTH_TOKEN",
      "OPENAI_API_KEY", "MINIMAX_API_KEY", "GITHUB_TOKEN",
      "LLMWIKI_PROVIDER=", "LLMWIKI_CLAUDE_SETTINGS_PATH", "LLMWIKI_PROVIDER_INVOCATION_MODULE"]) {
      expect(childEnv, route).not.toContain(route);
    }
    expect(childEnv).toContain("HOME=");
  });

  it("the SCRIPT closes every escape route it claims: the unsets and the fresh HOME are in its text", async () => {
    // The reader pair above witnesses the MECHANISM; this pins the SCRIPT to
    // it — deleting any unset from scripts/test-keyless.sh goes red here.
    const script = await readFile(path.join(process.cwd(), "scripts", "test-keyless.sh"), "utf8");
    for (const route of [
      "ANTHROPIC_API_KEY", "CLAUDE_API_KEY", "ANTHROPIC_AUTH_TOKEN",
      "OPENAI_API_KEY", "MINIMAX_API_KEY", "GITHUB_TOKEN",
      "LLMWIKI_PROVIDER", "LLMWIKI_CLAUDE_SETTINGS_PATH", "LLMWIKI_PROVIDER_INVOCATION_MODULE",
    ]) {
      expect(script, route).toContain(`-u ${route}`);
    }
    expect(script).toContain('HOME="$FRESH_HOME"');
    // A repo .env would let CLI subprocesses reload credentials; the gate
    // must refuse beside one rather than pretend determinism.
    expect(script).toContain("-f .env");
  });
});
