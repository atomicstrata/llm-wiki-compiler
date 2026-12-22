/**
 * Tests for `llmwiki proof`, the credential-free first-run proof.
 *
 * The CLI cases run the built binary in a clean directory with provider
 * credentials removed. The MCP case connects the same wiki through the real
 * stdio protocol and checks that `get_context_pack` returns the same evidence
 * as the CLI. That is protocol evidence only; it does not qualify any real
 * MCP client. The failed-verification case injects a pack builder, because the
 * shipped sample cannot be made to fail from the command line.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "fs/promises";
import { execFileSync } from "child_process";
import os from "os";
import path from "path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { connectMcpClient, parseToolPayload } from "./fixtures/mcp-test-env.js";
import { pathWith, posixShell } from "./fixtures/posix-shell.js";
import { CLI_RUNTIME_FLAGS, CLI, expectCLIExit, expectCLIFailure, runCLI } from "./fixtures/run-cli.js";
import proofCommand, { findProofEvidence } from "../src/commands/proof.js";
import { SAMPLE_FACT_LINE, SAMPLE_PROMPT, SAMPLE_SOURCE_FILE } from "../src/commands/proof-sample.js";
import type { ContextPack } from "../src/context/types.js";

const NO_CREDENTIALS = {
  ANTHROPIC_API_KEY: undefined,
  OPENAI_API_KEY: undefined,
  LLMWIKI_PROVIDER: undefined,
} as const;

interface ProofJson {
  ok: boolean;
  root: string;
  evidence: { file: string; start: number; end: number; text: string } | null;
  commands: { serve: string };
}

let cleanDir: string;

beforeEach(async () => {
  cleanDir = await mkdtemp(path.join(os.tmpdir(), "proof-cmd-"));
});

afterEach(async () => {
  await rm(cleanDir, { recursive: true, force: true });
});

async function runProof(extra: string[]): Promise<ProofJson> {
  const result = await runCLI(["proof", "--json", ...extra], cleanDir, NO_CREDENTIALS);
  expectCLIExit(result, 0);
  return JSON.parse(result.stdout) as ProofJson;
}

describe("`llmwiki proof`", () => {
  it("passes in a new directory with no credentials and reports the cited line range", async () => {
    const target = path.join(cleanDir, "sample");
    const proof = await runProof(["--dir", target]);
    expect(proof.ok).toBe(true);
    expect(proof.root).toBe(target);
    expect(proof.evidence).toEqual({ file: SAMPLE_SOURCE_FILE, start: 4, end: 4, text: SAMPLE_FACT_LINE });
  });

  it("builds a wiki that `llmwiki lint` accepts", async () => {
    const target = path.join(cleanDir, "sample");
    await runProof(["--dir", target]);
    const lint = await runCLI(["lint"], target, NO_CREDENTIALS);
    expectCLIExit(lint, 0);
  });

  it("uses a new temporary directory when --dir is omitted", async () => {
    const proof = await runProof([]);
    try {
      expect(path.basename(proof.root)).toStartWith("llmwiki-proof-");
      expect(proof.ok).toBe(true);
    } finally {
      await rm(proof.root, { recursive: true, force: true });
    }
  });

  it("refuses an occupied directory before writing anything", async () => {
    const occupied = path.join(cleanDir, "mine");
    await mkdir(occupied);
    await writeFile(path.join(occupied, "keep.txt"), "mine", "utf-8");
    const result = await runCLI(["proof", "--dir", occupied], cleanDir, NO_CREDENTIALS);
    expectCLIFailure(result);
    expect(result.stderr).toContain("is not empty");
    expect(await readdir(occupied)).toEqual(["keep.txt"]);
  });

  it("exits nonzero when the evidence does not come back", async () => {
    const emptyPack = { primary: [] } as unknown as ContextPack;
    const target = path.join(cleanDir, "sample");
    const code = await proofCommand({ dir: target, json: true }, async () => emptyPack);
    expect(code).toBe(1);
    expect(findProofEvidence(emptyPack)).toBeNull();
  });
});

/** A directory name holding a literal `$` and an apostrophe, which `sh` expands or splits if unquoted. */
const HOSTILE_COMPONENT = "Archive $2026 it's";

/** A PATH directory whose `llmwiki` runs the built CLI, so printed commands run as a user would type them. */
async function installShim(dir: string): Promise<string> {
  const bin = path.join(dir, "bin");
  await mkdir(bin);
  const script = `#!/bin/sh\nexec '${process.execPath}' ${CLI_RUNTIME_FLAGS.join(" ")} '${CLI}' "$@"\n`;
  await writeFile(path.join(bin, "llmwiki"), script, "utf-8");
  await chmod(path.join(bin, "llmwiki"), 0o755);
  return bin;
}

/** A minimal child environment: the shim first on PATH, no provider keys, HOME inside the test tree. */
function shimEnv(shimBin: string): Record<string, string> {
  // Windows processes need SystemRoot and a temp directory to start; nothing else (no provider keys) is inherited.
  const system = Object.fromEntries(["SystemRoot", "TEMP", "TMP"].flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name]!]])));
  return { ...system, PATH: pathWith([shimBin, ...posixShell("sh").toolDirs], process.env.PATH), HOME: cleanDir };
}

describe("`llmwiki proof` printed reuse commands", () => {
  it("run under a real POSIX sh when the path holds a dollar sign and an apostrophe", async () => {
    const target = path.join(cleanDir, HOSTILE_COMPONENT, "sample");
    const shimBin = await installShim(cleanDir);
    const printed = await runCLI(["proof", "--dir", target], cleanDir, NO_CREDENTIALS);
    expectCLIExit(printed, 0);
    const contextLine = printed.stdout.split("\n").find((l) => l.includes("llmwiki context"));
    expect(contextLine).toBeDefined();
    const env = shimEnv(shimBin);
    // Synchronous spawn: Bun's async execFile puts the parent's PATH directories ahead of the given PATH, which could run another `llmwiki` before the shim.
    const ran = { stdout: execFileSync(posixShell("sh").shell, ["-c", contextLine!.trim()], { env, encoding: "utf8" }) };
    expect(ran.stdout).toContain(SAMPLE_FACT_LINE);
    expect(ran.stdout).toContain(`${SAMPLE_SOURCE_FILE}:4-4`);
  });

  it("serve command in the JSON output starts the wiki over stdio under a real POSIX sh", async () => {
    const target = path.join(cleanDir, HOSTILE_COMPONENT, "sample");
    const shimBin = await installShim(cleanDir);
    const proof = await runProof(["--dir", target]);
    const env = shimEnv(shimBin);
    const transport = new StdioClientTransport({ command: posixShell("sh").shell, args: ["-c", proof.commands.serve], env, stderr: "ignore" });
    const client = new Client({ name: "proof-reuse", version: "0.0.0" });
    await client.connect(transport);
    try {
      const result = await client.callTool({ name: "get_context_pack", arguments: { prompt: SAMPLE_PROMPT, includeSources: true } });
      expect(findProofEvidence(parseToolPayload<ContextPack>(result as CallToolResult))).toEqual(proof.evidence);
    } finally {
      await client.close();
    }
  }, 30_000);
});

describe("`llmwiki proof` sample over MCP stdio", () => {
  it("returns the same evidence through get_context_pack as the CLI", async () => {
    const target = path.join(cleanDir, "sample");
    const proof = await runProof(["--dir", target]);
    const { client, transport } = await connectMcpClient(target);
    try {
      const result = await client.callTool({
        name: "get_context_pack",
        arguments: { prompt: SAMPLE_PROMPT, includeSources: true },
      });
      const pack = parseToolPayload<ContextPack>(result as CallToolResult);
      expect(findProofEvidence(pack)).toEqual(proof.evidence);
    } finally {
      await client.close();
      await transport.close();
    }
  }, 30_000);
});
