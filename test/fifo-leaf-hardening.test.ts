/**
 * A FIFO planted at a hardened project leaf must be refused, never opened in a
 * way that blocks: O_NOFOLLOW alone does not stop a FIFO, and a blocked open
 * hangs the command (usually while it holds the project lock). Each case plants
 * a FIFO at one leaf and requires the real reader or writer to settle promptly
 * with its fail-closed result. Planted FIFOs are released after every test so a
 * regression that does block cannot wedge the test worker.
 *
 * Windows has no FIFO (and no `mkfifo`), so there the same readers, writers, controls, CLI status and both custody
 * swaps run against the closest native non-regular leaf the platform has: a directory planted at the leaf. That
 * exercises the same fail-closed "not a regular file" refusal; it says nothing about Windows FIFO or named-pipe
 * semantics. `LLMWIKI_TEST_NONREGULAR_LEAF=directory` selects that leaf on any host, so the Windows route can run
 * where `mkfifo` exists (the planting lives in fixtures/fifo.ts).
 */
import { afterEach, expect, it, vi } from "bun:test";
import { restoreEnv, stubEnv } from "./stubs.js";
import { constants as fsConstants } from "node:fs";
import { mkdir, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { copyIntoCustody, publishCustodyLocked } from "../src/preparations/attempts/custody.js";
import { mintPreparationId } from "../src/preparations/ids.js";
import { preparationPaths } from "../src/preparations/paths.js";
import * as noFollow from "../src/utils/no-follow-open.js";
import { loadProfile } from "../src/profile/load.js";
import { loadBatch } from "../src/trust/journal.js";
import { readConfinedRaw } from "../src/utils/embeddings-store.js";
import { openGraphFileAppend, openGraphFileRead } from "../src/utils/jsonl-store.js";
import { acquireLock } from "../src/utils/lock.js";
import { NoFollowOpenError, openFileNoFollow } from "../src/utils/no-follow-open.js";
import { readPendingMarker } from "../src/utils/pending-embeddings.js";
import { timeStage } from "../src/utils/stage-timing.js";
import { readStateClassified } from "../src/utils/state.js";
import { PENDING_EMBEDDINGS_FILE, PROFILE_FILE, QUARANTINED_EMBEDDINGS_FILE, STATE_FILE } from "../src/utils/constants.js";
import { PENDING_EMBEDDINGS_UNAVAILABLE_CODE } from "../src/trust/pending-embeddings-warning.js";
import { makeNonRegularLeaf, NON_REGULAR_LEAF, USE_DIRECTORY_LEAF } from "./fixtures/fifo.js";
import { expectCLIExit, formatCLIFailure, runCLI } from "./fixtures/run-cli.js";

const SETTLE_MS = 3000;
/**
 * Bound on the `llmwiki status` subprocess in the CLI case. The planted FIFO has no
 * writer until afterEach, so a command that blocked on it would not finish within this
 * bound and would fail the case; the bound leaves room for a cold process start. It
 * covers only the direct child, inside the case's own 20 s limit.
 */
const CLI_KILL_AFTER_MS = 15_000;
const planted: string[] = [];
/** A directory stands in for the FIFO where there is no `mkfifo` (see fixtures/fifo.ts); titles name the leaf used. */
const LEAF = NON_REGULAR_LEAF;

afterEach(async () => {
  restoreEnv();
  // Opening the FIFO read-write releases any open still blocked on it.
  for (const fifo of planted.splice(0)) {
    await open(fifo, fsConstants.O_RDWR | fsConstants.O_NONBLOCK).then(h => h.close(), () => {});
  }
});

/** A fresh project root with an empty `.llmwiki`. */
async function project(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "llmwiki-fifo-"));
  await mkdir(path.join(root, ".llmwiki"), { recursive: true });
  return root;
}

/** Plant the non-regular leaf (a FIFO, or a directory on Windows) at `relative` under `root`; return its absolute path. */
async function plantFifo(root: string, relative: string): Promise<string> {
  const leaf = path.join(root, relative);
  await mkdir(path.dirname(leaf), { recursive: true });
  if (await makeNonRegularLeaf(leaf)) planted.push(leaf);
  return leaf;
}

/** Resolve with the operation's outcome, or report that it blocked. */
async function settle<T>(operation: Promise<T>): Promise<{ value?: T; error?: unknown } | "blocked"> {
  const timeout = new Promise<"blocked">(resolve => setTimeout(() => resolve("blocked"), SETTLE_MS));
  return Promise.race([operation.then(value => ({ value }), error => ({ error })), timeout]);
}

it(`refuses a ${LEAF} for reading and for appending instead of blocking`, async () => {
  const fifo = await plantFifo(await project(), ".llmwiki/leaf");
  const read = await settle(openFileNoFollow(fifo, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW));
  if (USE_DIRECTORY_LEAF) {
    // How a platform words the refusal of a directory open varies; it must still be a prompt refusal.
    expect(read).not.toBe("blocked");
    expect(read).toHaveProperty("error");
  } else {
    expect(read).toEqual({ error: expect.any(NoFollowOpenError) });
    expect((read as { error: NoFollowOpenError }).error.reason).toBe("not-regular");
  }
  const append = await settle(openFileNoFollow(fifo, fsConstants.O_WRONLY | fsConstants.O_APPEND | fsConstants.O_NOFOLLOW));
  expect(append).not.toBe("blocked");
  expect(append).toHaveProperty("error");
});

it("still opens and reads a regular file", async () => {
  const root = await project();
  const file = path.join(root, ".llmwiki/leaf");
  await writeFile(file, "ok");
  const handle = await openFileNoFollow(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
  try { expect(await handle.readFile("utf8")).toBe("ok"); } finally { await handle.close(); }
});

it.each([PENDING_EMBEDDINGS_FILE, QUARANTINED_EMBEDDINGS_FILE])(`reports an embedding retry marker ${LEAF} at %s as unavailable`, async marker => {
  const root = await project();
  await plantFifo(root, marker);
  const file = marker === PENDING_EMBEDDINGS_FILE ? undefined : QUARANTINED_EMBEDDINGS_FILE;
  expect(await settle(readPendingMarker(root, file))).toEqual({ value: expect.objectContaining({ status: "unavailable" }) });
});

it(`classifies a state.json ${LEAF} as corrupt`, async () => {
  const root = await project();
  await plantFifo(root, STATE_FILE);
  expect(await settle(readStateClassified(root))).toEqual({ value: expect.objectContaining({ status: "corrupt" }) });
});

it(`does not block acquiring the project lock when the lock leaf is a ${LEAF}`, async () => {
  const root = await project();
  await plantFifo(root, ".llmwiki/lock");
  expect(await settle(acquireLock(root))).toEqual({ value: expect.any(Boolean) });
});

it(`treats embedding-store, journal and profile ${LEAF} leaves as unreadable`, async () => {
  const root = await project();
  await plantFifo(root, ".llmwiki/embeddings.json");
  await plantFifo(root, ".llmwiki/journal/batch-1.json");
  await plantFifo(root, PROFILE_FILE);
  expect(await settle(readConfinedRaw(root))).toEqual({ value: null });
  expect(await settle(loadBatch(root, "batch-1"))).toEqual({ value: null });
  expect(await settle(loadProfile(root))).toHaveProperty("error");
});

it(`refuses a graph store ${LEAF} for reading and appending`, async () => {
  const fifo = await plantFifo(await project(), "wiki/graph/relations.jsonl");
  const symlinkError = (message: string) => new Error(message);
  expect(await settle(openGraphFileRead(fifo, symlinkError))).toHaveProperty("error");
  expect(await settle(openGraphFileAppend(fifo, symlinkError))).toHaveProperty("error");
});

it(`refuses a ${LEAF} as a custody copy source`, async () => {
  const root = await project();
  const fifo = await plantFifo(root, "output.bin");
  await mkdir(path.join(root, "custody"));
  expect(await settle(copyIntoCustody(fifo, path.join(root, "custody"), "0".repeat(64), 1024))).toEqual({ value: null });
});

// Regression guard: the timing sink already opened with O_NONBLOCK before this change.
it(`skips a ${LEAF} stage-timing sink without delaying the measured work`, async () => {
  const root = await project();
  stubEnv("LLMWIKI_STAGE_TIMING_FILE", await plantFifo(root, "timing.jsonl"));
  expect(await settle(timeStage("compile.finalize", async () => "done"))).toEqual({ value: "done" });
});

it(`keeps \`llmwiki status\` responsive with a ${LEAF} planted at the pending-embeddings marker`, async () => {
  const root = await project();
  await plantFifo(root, PENDING_EMBEDDINGS_FILE);
  const env = { LLMWIKI_EMBEDDINGS: "off", OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "" };
  const run = await runCLI(["status", "--json"], root, env, { timeoutMs: CLI_KILL_AFTER_MS });
  expect(run.killed, `status did not finish within ${CLI_KILL_AFTER_MS} ms while the FIFO had no writer:\n${formatCLIFailure(run)}`).toBe(false);
  expectCLIExit(run, 0);
  const warnings = (JSON.parse(run.stdout) as { warnings?: { code: string }[] }).warnings ?? [];
  expect(warnings.map(warning => warning.code)).toContain(PENDING_EMBEDDINGS_UNAVAILABLE_CODE);
}, 20_000);

/** One pending custody object holding `body`, as an attempt leg would leave it. */
async function custodyObject(root: string, body: string) {
  const tempPath = path.join(root, "custody", "object.bin");
  await mkdir(path.dirname(tempPath), { recursive: true });
  await writeFile(tempPath, body);
  const digest = `sha256:${createHash("sha256").update(body).digest("hex")}`;
  const ref = { digest, byteCount: Buffer.byteLength(body) } as Parameters<typeof publishCustodyLocked>[2][number]["ref"];
  return { tempPath, ref };
}

const LOCATION = { workspaceId: "ws-fifo", preparationId: mintPreparationId() };

/** A project whose preparation evidence directory exists, as publication expects. */
async function preparationProject(): Promise<string> {
  const root = await project();
  await mkdir(preparationPaths(root, LOCATION.workspaceId).evidenceRoot(LOCATION.preparationId), { recursive: true });
  return root;
}

it("control: publishes a regular custody object", async () => {
  const root = await preparationProject();
  // Regular publication includes durable flushes; use the configured test budget.
  expect(await publishCustodyLocked(root, LOCATION, [await custodyObject(root, "evidence")], 1024)).toBe(true);
});

it(`refuses a custody object replaced by a ${LEAF} before verification`, async () => {
  const root = await preparationProject();
  const item = await custodyObject(root, "evidence");
  await rm(item.tempPath);
  await plantFifo(root, path.relative(root, item.tempPath));
  expect(await settle(publishCustodyLocked(root, LOCATION, [item], 1024))).toEqual({ value: false });
});

// The swap lands after verification succeeded, on the CAS link's own open:
// the second open of the same object. If the link stage bypassed the hardened
// helper, no swap would happen and `swapped` would stay false.
it(`refuses a custody object replaced by a ${LEAF} between verification and the CAS link`, async () => {
  const root = await preparationProject();
  const item = await custodyObject(root, "evidence");
  const real = noFollow.openFileNoFollow;
  let opens = 0;
  let swapped = false;
  vi.spyOn(noFollow, "openFileNoFollow").mockImplementation(async (file, flags, mode) => {
    if (file === item.tempPath && ++opens === 2) {
      await rm(file);
      await plantFifo(root, path.relative(root, file));
      swapped = true;
    }
    return real(file, flags, mode);
  });
  expect(await settle(publishCustodyLocked(root, LOCATION, [item], 1024))).toEqual({ value: false });
  expect(swapped).toBe(true);
});
