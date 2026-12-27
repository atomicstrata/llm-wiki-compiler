/**
 * @file src/compiler/compile-dry-run.ts
 * @description `llmwiki compile --dry-run` (SDK {@link compileDryRun}): what
 * the next compile would extract and generate, with NO model call, NO
 * provider credential and NO write.
 *
 * ORDER. The rebuild selection is normalized and refused exactly as a real
 * compile refuses it; the expected-scale gate refuses exactly as it does
 * before a real compile. Then the project's body is chosen as a real compile
 * chooses it: a project whose segmented compile state is the authority is
 * planned by the bounded segmented planner (`./batch/dry-run.ts`), every
 * other project by the classic planner here.
 *
 * CLASSIC: ZERO WRITES. The plan runs the compile's OWN preparation
 * (`prepareCompile`: change detection, prompt-modifier promotion, the rebuild
 * promotion, the pending-candidate rule, snapshot-reuse eligibility, the
 * shared-owner closure, reconciliation) over a read-only seam: the compile
 * state is read by the side-effect-free classifier (a corrupt `state.json` is
 * reported, never backed up), the candidate queue is listed, and any attempt
 * to emit or discard a candidate throws. No lock is taken and the journal is
 * not recovered: a pending or unsafe journal is REPORTED (read-only health
 * probe). Detection reads and hashes every selected source, as a compile
 * does, so its cost grows with the source tree. The plan is a snapshot: a
 * concurrent writer can change what the real compile then finds.
 */

import { compileStateSegmented } from "../cstate/records.js";
import { scaleGateRefusal } from "../scale/gate.js";
import { diskLocalReads } from "../storage/disk-local-reads.js";
import { diskLocalRecords } from "../storage/disk-local-records.js";
import { readStateClassifiedFrom, StateTooNewError } from "../utils/state.js";
import { withQuiet } from "../utils/output.js";
import { assertRecordTime } from "../utils/record-time.js";
import type { CompileOptions, WikiState } from "../utils/types.js";
import type { BatchRunOptions } from "./batch/contracts.js";
import { assertSupportedBatchOptions } from "./batch/options.js";
import { diskProposalReads, localCompileAccess, type CompileAccess } from "./compile-access.js";
import { prepareCompile, type CompilePreparation } from "./compile-phases.js";
import { capped, finishPlan, journalVerdict, plannedSections, zeroDryRunCounts, type CompileDryRunPlanV1, type DryRunCountsV1, type DryRunSectionsV1, type SectionedSourceV1 } from "./dry-run-plan.js";
import { planSegmentedDryRun } from "./batch/dry-run.js";
import { withConceptBudget } from "./concept-policy.js";
import { withRunNoPagesLimit, withRunSystemPolicy } from "./prompt-modifiers.js";
import { checkedRebuildSources } from "./rebuild-sources.js";
import { assertSectionOptions, sectionsOf, withSections } from "./source-sections.js";

/** What a classic dry run touches. */
const CLASSIC_ACCESS = "read-only: no lock, journal recovery, page, state, candidate or run-store write; every selected source is read and hashed";

/** A read-only seam over the project at `root`, starting from `state`: candidates are listed, never written. */
function readOnlyAccess(root: string, state: WikiState): CompileAccess {
  const refuse = async (): Promise<never> => { throw new Error("a dry run writes no review candidate"); };
  return localCompileAccess(diskLocalReads(root), {
    ...diskProposalReads(root),
    readState: async () => state,
    emitCandidate: refuse,
    discardCandidatesForSlug: refuse,
  });
}

/** The counts of a classic preparation. */
function classicCounts(prep: CompilePreparation, forced: ReadonlySet<string>): DryRunCountsV1 {
  const counts = zeroDryRunCounts();
  for (const change of prep.detected) {
    counts[change.status] += 1;
    if (change.status !== "deleted") counts.listed += 1;
    if (change.status === "unchanged" && forced.has(change.file)) counts.forced += 1;
  }
  counts.toExtract = prep.buckets.toCompile.length;
  counts.affected = prep.affected.length;
  counts.direct = counts.toExtract - counts.affected;
  counts.reuseEligible = prep.buckets.toCompile.filter((change) => prep.reusableSources.has(change.file)).length;
  counts.reconciliation = prep.reconciliationSlugs.size;
  return counts;
}

/** The pages the current (pre-extraction) ownership of the scheduled sources names, plus the reconciliation pages. */
function ownershipPagesOf(prep: CompilePreparation): Set<string> {
  const pages = new Set(prep.reconciliationSlugs);
  for (const change of prep.buckets.toCompile) for (const slug of prep.state.sources[change.file]?.concepts ?? []) pages.add(slug);
  return pages;
}

/** The requests that read the scheduled sources, split as the real compile splits them. Holds one source's text at a time. */
async function sectionsPlan(access: CompileAccess, prep: CompilePreparation): Promise<DryRunSectionsV1> {
  const sources: SectionedSourceV1[] = [];
  for (const { file } of prep.buckets.toCompile) {
    const requests = sectionsOf(await access.readSource(file)).length;
    sources.push({ file, requests, reuseEligible: prep.reusableSources.has(file) });
  }
  return plannedSections(sources);
}

/** Plan the classic compile of `root` (see the file comment). */
async function planClassicDryRun(root: string, options: CompileOptions, rebuildSources: readonly string[]): Promise<CompileDryRunPlanV1> {
  const classified = await readStateClassifiedFrom(diskLocalRecords(root));
  if (classified.status === "too-new") throw new StateTooNewError(classified.state.version as number);
  const warnings: string[] = [];
  if (classified.status === "corrupt") warnings.push("state.json is corrupt: the real compile backs it up and starts fresh, so every source is planned as new");
  const access = readOnlyAccess(root, classified.state);
  const prep = await prepareCompile(access, async () => classified.state, options);
  const forced = new Set(rebuildSources);
  const detected = new Map(prep.detected.map((change) => [change.file, change.status]));
  return finishPlan({
    mode: "classic", access: CLASSIC_ACCESS, rebuildSources,
    selected: rebuildSources.map((file) => ({ file, detected: detected.get(file)! })),
    ...(options.sectionBytes === undefined ? {} : { sections: await sectionsPlan(access, prep) }),
    counts: classicCounts(prep, forced), affected: capped(prep.affected), ownershipPages: capped(ownershipPagesOf(prep)),
    verdict: prep.buckets.toCompile.length === 0 && prep.buckets.deleted.length === 0 ? "nothing to compile" : "a compile would run this plan",
    warnings,
  }, await journalVerdict(root));
}

/** Refuse the options a dry run would otherwise silently ignore. */
function assertPlanOptions(options: CompileOptions & BatchRunOptions): void {
  if (options.batchSize !== undefined || options.restart !== undefined) throw new Error("a dry run plans the next compile; batchSize and restart (--batch-size, --restart) apply only to a real batch run");
  if (options.maxPromptBytes !== undefined) throw new Error("a dry run sends no request; maxPromptBytes (--max-prompt-bytes) applies only to a real compile");
  assertSectionOptions(options);
}

/**
 * Plan the next compile of the project at `root` without calling a model,
 * checking a provider or writing anything (see the file comment; a segmented
 * project's planner registers only the standard transient reader lease).
 * Planning runs quiet, so the caller's output is the plan alone.
 */
export async function compileDryRun(root: string, options: CompileOptions & BatchRunOptions = {}): Promise<CompileDryRunPlanV1> {
  // Copied before the first wait: the plan is for the options that were checked, whatever the caller does with its object.
  const called = { ...options };
  assertPlanOptions(called);
  assertRecordTime("compiledAt", called.compiledAt);
  return withQuiet(() => planDryRun(root, called));
}

/** {@link compileDryRun}'s body, under quiet output. */
async function planDryRun(root: string, options: CompileOptions): Promise<CompileDryRunPlanV1> {
  const rebuildSources = (await checkedRebuildSources(root, options.rebuildSources)) ?? [];
  const refusal = await scaleGateRefusal(root);
  if (refusal !== null) throw refusal;
  // A dry run must not plan options the real batch compile refuses; embeddings stay a reported verdict, not a throw.
  if (await compileStateSegmented(root)) assertSupportedBatchOptions(options);
  const checked = { ...options, rebuildSources };
  // The same run scopes the real compile establishes (compiler/index.ts), so the previewed modifier digest matches the run's.
  return withRunSystemPolicy(options.systemPolicy, () => withRunNoPagesLimit(options.noPagesLimit, () => withConceptBudget(options.maxConceptsPerSource, () => withSections(options.sectionBytes, async () => (await compileStateSegmented(root))
    ? planSegmentedDryRun(root, checked)
    : planClassicDryRun(root, checked, rebuildSources)))));
}
