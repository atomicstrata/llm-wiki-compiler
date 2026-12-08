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
import { mkdir, mkdtemp, readdir, rm, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { connectMcpClient, parseToolPayload } from "./fixtures/mcp-test-env.js";
import { expectCLIExit, expectCLIFailure, runCLI } from "./fixtures/run-cli.js";
import proofCommand, { findProofEvidence } from "../src/commands/proof.js";
import { SAMPLE_FACT, SAMPLE_PROMPT, SAMPLE_SOURCE_FILE } from "../src/commands/proof-sample.js";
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
    expect(proof.evidence).toMatchObject({ file: SAMPLE_SOURCE_FILE, start: 4, end: 5 });
    expect(proof.evidence?.text).toContain(SAMPLE_FACT);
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
