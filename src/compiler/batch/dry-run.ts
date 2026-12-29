/**
 * @file src/compiler/batch/dry-run.ts
 * @description The SEGMENTED `compile --dry-run` planner: the plan a batch
 * compile of a project whose segmented compile state is the authority would
 * build, computed with bounded memory and NO run store.
 *
 * ACCESS. Logically read-only. Reading segment snapshots (the compile state
 * and an active run's meta) follows the supported-reader protocol
 * (`../../segments/reader-lease.ts`): this process publishes its standard
 * transient reader lease under `.llmwiki/indexed-readers/` before its first
 * manifest read. That indexed-reader metadata is the dry run's only write; a
 * CLI process removes its lease at exit, an SDK caller's lease lives until its
 * process exits, a crash leaves a stale lease (recognised by pid and start
 * time) and the directory may remain, and a read-only filesystem can refuse
 * the read. No project mutation lock, journal recovery, page, state,
 * candidate, run-store or conversion write happens, and an active restore or
 * retirement refuses the read exactly as it refuses every reader.
 *
 * THE PLAN, as the batch phases build it: the pre-effect refusals
 * (`preflightBatch`), the full compile-state verification, the listing
 * (streamed walk, every source hashed through the bounded reader), detection
 * against point lookups (deletions found by a confined point check of each
 * state source, not by holding the listing), the prompt-modifier and rebuild
 * promotions, the pre-extraction shared-owner closure, reconciliation and the
 * snapshot-reuse gate. An active run is reported with what the compile would
 * do with it, by the compile's own read-only resume checks (resume, or refuse
 * a changed policy, selection, compile state or listed source). The working
 * set (direct, deleted, affected sources and known pages) refuses past
 * {@link MAX_DRY_RUN_PLAN} entries.
 */

import path from "node:path";
import { CompileStateError } from "../../cstate/contracts.js";
import { verifyCompileState } from "../../cstate/verify.js";
import { isSourceSelected, loadSourceSelectionFrom } from "../../sources/selection.js";
import { diskLocalReads } from "../../storage/disk-local-reads.js";
import { openConfinedLeaf } from "../../utils/confined-read.js";
import { SOURCES_DIR } from "../../utils/constants.js";
import type { CompileOptions } from "../../utils/types.js";
import { capped, finishPlan, journalVerdict, MAX_DRY_RUN_PLAN, zeroDryRunCounts, type CompileDryRunPlanV1, type DryRunCountsV1, type SelectedSourceV1 } from "../dry-run-plan.js";
import { reusableInRebuild } from "../extraction-snapshot.js";
import { promptModifiersChanged } from "../prompt-modifiers.js";
import { BatchCompileError } from "./contracts.js";
import { assertListingCurrent, classify, walkSources } from "./detect.js";
import { preflightBatch } from "./driver.js";
import { activeRunId, BatchRun } from "./run-store.js";
import { policyDigest, revalidateRun } from "./run-select.js";
import { readSourceBounded } from "./sources.js";
import { StateSnapshot } from "./state-reads.js";

/** What a segmented dry run touches. */
const SEGMENTED_ACCESS = "logically read-only: registers only the standard transient indexed-reader lease (.llmwiki/indexed-readers; removed at CLI exit, held until an SDK process exits, stale after a crash); no lock, journal recovery, page, state, candidate or run-store write; every selected source is read and hashed";

/** The planner's working sets. */
interface Working {
  readonly counts: DryRunCountsV1;
  readonly direct: Set<string>;
  readonly deleted: Set<string>;
  readonly affected: Set<string>;
  readonly selected: Map<string, SelectedSourceV1["detected"]>;
}

/** Refuse a plan whose working set passes the cap (rather than holding a huge project). */
function assertWithinPlan(size: number): void {
  if (size <= MAX_DRY_RUN_PLAN) return;
  throw new BatchCompileError("compile_batch_unsupported_option", `the dry-run plan holds more than ${MAX_DRY_RUN_PLAN} sources or pages; it refuses rather than hold them (page a real run with compile --report instead)`);
}

/** Add `item` to `set`, refusing past the plan cap. */
function addCapped(set: Set<string>, item: string): void {
  set.add(item);
  assertWithinPlan(set.size);
}

/** The listing and detection of every selected source (streamed; one source text resident at a time). */
async function detectListed(root: string, state: StateSnapshot, forced: ReadonlySet<string>, working: Working): Promise<void> {
  const promote = promptModifiersChanged(state.meta.promptModifiers ?? undefined);
  await walkSources(root, diskLocalReads(root), async (file) => {
    const detected = classify((await state.source(file))?.hash, (await readSourceBounded(root, file)).hash);
    working.counts.listed += 1;
    working.counts[detected] += 1;
    if (forced.has(file)) working.selected.set(file, detected);
    if (detected === "unchanged" && forced.has(file)) working.counts.forced += 1;
    if (detected !== "unchanged" || promote || forced.has(file)) addCapped(working.direct, file);
  });
}

/** Whether state source `file` is still a selected confined regular file (what the walk would list). */
async function stillListed(root: string, file: string, selection: Awaited<ReturnType<typeof loadSourceSelectionFrom>>): Promise<boolean> {
  if (!isSourceSelected(file, selection)) return false;
  const leaf = path.join(root, SOURCES_DIR, file);
  const opened = await openConfinedLeaf(root, leaf, path.dirname(leaf));
  if (opened.kind === "confirmed") await opened.handle.close().catch(() => {});
  return opened.kind === "confirmed";
}

/** The state's sources the listing no longer holds (one confined point check each). */
async function detectDeleted(root: string, state: StateSnapshot, working: Working): Promise<void> {
  const selection = await loadSourceSelectionFrom(diskLocalReads(root));
  for await (const file of state.sourcesInOrder()) {
    if (await stillListed(root, file, selection)) continue;
    working.counts.deleted += 1;
    addCapped(working.deleted, file);
  }
}

/** Whether `file` is excluded from the closure: compiled directly or deleted. */
const excluded = (working: Working, file: string): boolean => working.direct.has(file) || working.deleted.has(file);

/** Schedule `owner` as affected (queued for the walk) unless it is excluded or already affected. */
function affect(working: Working, queue: string[], owner: string): void {
  if (excluded(working, owner) || working.affected.has(owner)) return;
  addCapped(working.affected, owner);
  queue.push(owner);
}

/** Schedule every live owner of every concept `file` holds in the state. */
async function affectCoOwners(state: StateSnapshot, working: Working, queue: string[], file: string): Promise<void> {
  for (const slug of (await state.source(file))?.concepts ?? []) for await (const owner of state.owners(slug)) affect(working, queue, owner);
}

/** The pre-extraction shared-owner closure: seeds are the direct and deleted sources, then the frozen slugs' live owners. */
async function closure(state: StateSnapshot, working: Working): Promise<void> {
  const queue = [...working.direct, ...working.deleted];
  for await (const slug of state.frozen()) for await (const owner of state.owners(slug)) affect(working, queue, owner);
  const visited = new Set<string>();
  for (let index = 0; index < queue.length; index += 1) {
    const file = queue[index]!;
    if (visited.has(file)) continue;
    addCapped(visited, file);
    await affectCoOwners(state, working, queue, file);
  }
}

/** The reconciliation slugs: the frozen ones, then deleted sources' concepts a surviving source still owns. */
async function reconciliation(state: StateSnapshot, working: Working): Promise<Set<string>> {
  const slugs = new Set<string>();
  for await (const slug of state.frozen()) addCapped(slugs, slug);
  for (const file of working.deleted) for (const slug of (await state.source(file))?.concepts ?? []) {
    for await (const owner of state.owners(slug)) if (!working.deleted.has(owner)) { addCapped(slugs, slug); break; }
  }
  return slugs;
}

/** How many affected sources may use their saved extraction (the batch extraction's own rule). */
async function reuseEligible(state: StateSnapshot, working: Working): Promise<number> {
  if (state.meta.frozen === 0 && working.deleted.size === 0) return working.affected.size;
  let eligible = 0;
  for (const file of working.affected) if (reusableInRebuild(await state.source(file))) eligible += 1;
  return eligible;
}

/** The pages the current (pre-extraction) ownership of the scheduled sources names, plus the reconciliation pages. */
async function ownershipPages(state: StateSnapshot, working: Working, reconciled: ReadonlySet<string>): Promise<Set<string>> {
  const pages = new Set(reconciled);
  for (const file of [...working.direct, ...working.affected]) for (const slug of (await state.source(file))?.concepts ?? []) addCapped(pages, slug);
  return pages;
}

/**
 * What the compile would do with the active run, if there is one, by the
 * compile's OWN resume checks on a read-only open (no attempt recorded): the
 * policy and selection, the compile state until the run's commit, and (once
 * its listing is complete) every listed source re-walked and re-hashed.
 */
async function activeRunVerdict(root: string, policy: string): Promise<string | null> {
  const active = await activeRunId(root);
  if (active === null) return null;
  const run = await BatchRun.open(root, active);
  try {
    await revalidateRun(run, { root, policy });
    if (run.meta.phase !== "listing") await assertListingCurrent(run, diskLocalReads(root));
  } catch (error) {
    if (error instanceof BatchCompileError) return `refuses: active batch run ${active} cannot resume (${error.message})`;
    throw error;
  }
  return `resumes active batch run ${active} at phase ${run.meta.phase}; that run continues its own committed plan (this plan is of the current inputs)`;
}

/** The verdict: a pre-effect refusal, the active run's fate, or a fresh run. */
async function verdictOf(root: string, options: CompileOptions): Promise<string> {
  try {
    const fixed = await preflightBatch(root, options);
    return (await activeRunVerdict(root, await policyDigest(root, fixed.schema, fixed.reviewPolicy, options))) ?? "a new batch run would run this plan";
  } catch (error) {
    if (error instanceof BatchCompileError) return `refuses before any effect: ${error.message}`;
    throw error;
  }
}

/** Refuse, as the batch compile does, a compile state that fails verification. */
async function assertStateVerified(root: string): Promise<void> {
  const verification = await verifyCompileState(root);
  if (verification.ok) return;
  throw new CompileStateError("compile_state_unavailable", `the segmented compile state failed verification (${verification.problems.slice(0, 3).join("; ")}); a compile would refuse; inspect it with llmwiki catalog verify`);
}

/** Plan the batch compile of the segmented project at `root` (see the file comment). */
export async function planSegmentedDryRun(root: string, options: CompileOptions): Promise<CompileDryRunPlanV1> {
  const verdict = await verdictOf(root, options);
  await assertStateVerified(root);
  const state = await StateSnapshot.open(root);
  const rebuildSources = options.rebuildSources ?? [];
  const working: Working = { counts: zeroDryRunCounts(), direct: new Set(), deleted: new Set(), affected: new Set(), selected: new Map() };
  await detectListed(root, state, new Set(rebuildSources), working);
  await detectDeleted(root, state, working);
  await closure(state, working);
  const reconciled = await reconciliation(state, working);
  const { counts } = working;
  Object.assign(counts, { direct: working.direct.size, affected: working.affected.size, toExtract: working.direct.size + working.affected.size, reconciliation: reconciled.size });
  counts.reuseEligible = await reuseEligible(state, working);
  return finishPlan({
    mode: "batch", access: SEGMENTED_ACCESS, rebuildSources,
    selected: rebuildSources.map((file) => ({ file, detected: working.selected.get(file) ?? "deleted" })),
    counts, affected: capped(working.affected), ownershipPages: capped(await ownershipPages(state, working, reconciled)),
    verdict, warnings: [],
  }, await journalVerdict(root));
}
