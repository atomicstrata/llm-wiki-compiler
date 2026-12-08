/**
 * Pack-and-install smoke test.
 *
 * Reproduces what end users actually do: `npm install llm-wiki-compiler`.
 * Our standard test suite installs from the locked dependency tree, which
 * masks bugs that only appear when transitive deps resolve fresh. v0.5.0
 * shipped with a startup crash for exactly this reason — `youtube-transcript`
 * 1.3.1 added an exports map that hid the deep import we were using, but
 * our lockfile pinned 1.3.0 so CI never saw it.
 *
 * What this test does:
 *  1. `npm pack` the standard facade and its version-locked workspace packages.
 *  2. Install those tarballs into a throwaway directory (no lockfile from
 *     this repo, so deps resolve fresh against the registry).
 *  3. Invoke the installed `llmwiki` binary with `--version`, `--help`,
 *     and `ingest --help`. Any crash or non-zero exit fails the test.
 *
 * Because installing all production deps fresh is slow (~30–60s) and
 * requires registry access, the test is skipped locally by default. It
 * runs automatically in CI (where `CI=true` is set), and devs can force
 * it locally via `RUN_PACK_INSTALL_SMOKE=1 npm test`.
 */

import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { execFile } from "child_process";
import { promisify } from "util";
import { mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import path from "path";
import { tmpdir } from "os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { npmCommand } from "./fixtures/npm-command.js";

const exec = promisify(execFile);

/** Matches CI environments (GitHub Actions sets CI=true). */
const SHOULD_RUN =
  process.env.CI === "true" || process.env.RUN_PACK_INSTALL_SMOKE === "1";

/** npm install over the network can be slow; give it a generous ceiling. */
const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;

interface PackedTarball {
  /** Absolute paths to the facade and its unpublished workspace dependencies. */
  paths: string[];
  /** Directory the tarball lives in (caller must clean up). */
  dir: string;
}

/**
 * Run `npm pack` against the current project and return the tarball path.
 * Uses --json so we don't have to parse the human-readable output.
 */
async function packProject(): Promise<PackedTarball> {
  const dir = await mkdtemp(path.join(tmpdir(), "llmwiki-pack-"));
  try {
    const paths: string[] = [];
    for (const entry of ["packages/llmwiki-core", "packages/llmwiki-local-workflows", "."]) {
      const { stdout } = await exec(
        ...npmCommand(["pack", "--pack-destination", dir, "--json", "--ignore-scripts"]),
        { cwd: path.join(process.cwd(), entry) },
      );
      const [packed] = JSON.parse(stdout) as Array<{ filename: string }>;
      paths.push(path.join(dir, packed.filename));
    }
    return { paths, dir };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Install a tarball into the given empty project directory. Deps resolve
 * against the live registry — no lockfile inheritance from llmwiki itself
 * — so this mirrors what `npm install -g llm-wiki-compiler` does for end
 * users. Caller owns `root` lifecycle so an install failure still leaves
 * a known directory for afterAll cleanup.
 */
async function installTarballInto(root: string, tarballPaths: string[]): Promise<string> {
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "llmwiki-smoke", version: "1.0.0", private: true })}\n`,
    "utf-8",
  );
  await exec(...npmCommand(["install", "--no-fund", "--no-audit", ...tarballPaths]), {
    cwd: root,
    timeout: INSTALL_TIMEOUT_MS,
  });
  return process.platform === "win32"
    ? path.join(root, "node_modules", "llm-wiki-compiler", "dist", "cli.js")
    : path.join(root, "node_modules", ".bin", "llmwiki");
}

/** POSIX executes the installed bin link; Windows needs Node, not a .cmd shim. */
function installedCommand(bin: string, args: string[]): [string, string[]] {
  return process.platform === "win32" ? [process.execPath, [bin, ...args]] : [bin, args];
}

/**
 * A child environment with nothing inherited from the developer's shell: no
 * provider keys, no user config. HOME and the XDG roots point into `work`, so
 * a user-level settings file cannot reach the packed CLI or MCP server.
 */
function scrubbedEnv(work: string): Record<string, string> {
  const home = path.join(work, "home");
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    XDG_STATE_HOME: path.join(home, ".local", "state"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    TMPDIR: work,
  };
  if (process.platform === "win32") env.SystemRoot = process.env.SystemRoot ?? "";
  return env;
}

/** The fields the proof must return: the sample source, its fact line, and that one-line range. */
const EXPECTED_EVIDENCE = {
  file: "harbor-ledger-notes.md",
  start: 4,
  end: 4,
  text: "Settled invoices are retained for 2191 days (six years) before the nightly sweep archives them.",
};

/** Serve the proof wiki with the installed binary over real stdio and read the same cited evidence. */
async function expectInstalledServeReturnsEvidence(root: string, env: Record<string, string>): Promise<void> {
  const [command, args] = installedCommand(installedBin, ["serve", "--root", root]);
  const transport = new StdioClientTransport({ command, args, env, stderr: "ignore" });
  const client = new Client({ name: "pack-proof", version: "0.0.0" });
  await client.connect(transport);
  try {
    const result = await client.callTool({
      name: "get_context_pack",
      arguments: { prompt: "settled invoices", includeSources: true },
    });
    const text = (result.content as Array<{ text: string }>).map((c) => c.text).join("");
    const pack = JSON.parse(text) as { primary: Array<{ citations: unknown[]; sourceWindows: unknown[] }> };
    const cited = pack.primary.flatMap((p) => p.citations);
    expect(cited).toContainEqual({ file: EXPECTED_EVIDENCE.file, start: 4, end: 4 });
    expect(pack.primary.flatMap((p) => p.sourceWindows)).toContainEqual(EXPECTED_EVIDENCE);
  } finally {
    await client.close();
  }
}

/** Path of the installed binary, set by the suite's beforeAll. */
let installedBin = "";

const describeOrSkip = SHOULD_RUN ? describe : describe.skip;

describeOrSkip("pack-and-install smoke", () => {
  let tarball: PackedTarball | null = null;
  let installRoot: string | null = null;
  let bin: string;

  beforeAll(async () => {
    // Create both temp dirs upfront so afterAll can clean them up even
    // when pack or install throws partway through.
    installRoot = await mkdtemp(path.join(tmpdir(), "llmwiki-install-"));
    tarball = await packProject();
    bin = await installTarballInto(installRoot, tarball.paths);
    installedBin = bin;
  }, INSTALL_TIMEOUT_MS + 60_000);

  afterAll(async () => {
    if (installRoot) await rm(installRoot, { recursive: true, force: true });
    if (tarball) await rm(tarball.dir, { recursive: true, force: true });
  });

  it("--version prints a semver string", async () => {
    const { stdout } = await exec(...installedCommand(bin, ["--version"]));
    expect(stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("--help lists the core commands", async () => {
    const { stdout } = await exec(...installedCommand(bin, ["--help"]));
    expect(stdout).toContain("ingest");
    expect(stdout).toContain("compile");
    expect(stdout).toContain("query");
  });

  it("proof passes from the packed install with no provider credentials", async () => {
    const work = await mkdtemp(path.join(tmpdir(), "llmwiki-proof-install-"));
    try {
      await mkdir(path.join(work, "home"));
      const env = scrubbedEnv(work);
      const { stdout } = await exec(
        ...installedCommand(bin, ["proof", "--json", "--dir", path.join(work, "sample")]),
        { cwd: work, env },
      );
      const proof = JSON.parse(stdout) as { ok: boolean; evidence: unknown };
      expect(proof.ok).toBe(true);
      expect(proof.evidence).toEqual(EXPECTED_EVIDENCE);
      await expectInstalledServeReturnsEvidence(path.join(work, "sample"), env);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });

  it("ingest --help exits cleanly", async () => {
    const { stdout } = await exec(...installedCommand(bin, ["ingest", "--help"]));
    expect(stdout).toContain("ingest");
  });
});
