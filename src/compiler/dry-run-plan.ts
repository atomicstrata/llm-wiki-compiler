/**
 * @file src/compiler/dry-run-plan.ts
 * @description The PLAN a `compile --dry-run` reports, shared by the classic
 * planner (`./compile-dry-run.ts`) and the segmented one (`./batch/dry-run.ts`)
 * so both bodies answer in one shape and a twin test can compare them.
 *
 * WHAT IS KNOWN, AND WHAT IS NOT. Before any model call a compile knows which
 * sources it extracts (the new, changed and explicitly rebuilt ones, plus
 * their shared-owner closure in the compile state), which of those may reuse a
 * committed extraction snapshot, and which pages their CURRENT ownership
 * names. It cannot know what extraction will answer: a fresh extraction can
 * name new concepts (more pages) or reach other owners (late closure rounds),
 * and the finalize tail (seed pages, link resolution, index, embeddings) is
 * not costed. Its page figure is a PRE-EXTRACTION, OWNERSHIP-BASED estimate
 * that can move either way (a re-extracted source may drop a concept, come
 * back empty or fail, orphaning or freezing a page without a generation call;
 * new concepts add calls), and its extraction figure is what it SCHEDULES,
 * not an exact model-call count. Both carry their basis; every expansion the
 * plan cannot price is flagged, never an invented exact cost.
 *
 * JOURNAL. A dry run never recovers the intent journal: an unsafe or
 * unreadable journal makes the verdict a refusal (the real compile refuses),
 * and a pending batch qualifies the verdict (its revert may change the plan).
 *
 * BOUNDED OUTPUT. Every list is capped at {@link DRY_RUN_LIST_CAP} entries
 * with its full total beside it; the segmented planner also refuses a plan
 * whose working set would pass {@link MAX_DRY_RUN_PLAN} entries rather than
 * holding an arbitrarily large project in memory.
 */

import { journalHealth } from "../trust/journal-health.js";
import type { SourceChange } from "../utils/types.js";

/** Most entries one plan list prints. */
const DRY_RUN_LIST_CAP = 50;
/** Most sources (or slugs) the segmented planner holds while planning; a larger plan refuses. */
export const MAX_DRY_RUN_PLAN = 20_000;

/** A capped list: its first entries (sorted) and how many there are in all. */
export interface DryRunListV1 { readonly total: number; readonly items: readonly string[]; readonly truncated: boolean }

/** One explicitly requested source and what detection found it to be. */
export interface SelectedSourceV1 { readonly file: string; readonly detected: SourceChange["status"] }

/** The counts a plan reports (all known before any model call). */
export interface DryRunCountsV1 {
  listed: number;
  new: number;
  changed: number;
  unchanged: number;
  deleted: number;
  /** Selected sources promoted from `unchanged` by the rebuild request. */
  forced: number;
  /** Sources compiled directly: new, changed (including promoted) ones. */
  direct: number;
  /** Unchanged sources scheduled by the shared-owner closure. */
  affected: number;
  /** direct + affected: the extractions known now (late rounds may add more). */
  toExtract: number;
  /** Of `toExtract`, unchanged sources that may reuse a valid committed snapshot (no model call when it validates). */
  reuseEligible: number;
  /** Frozen slugs and deleted sources' shared slugs: pages rebuilt cleanly or orphaned. */
  reconciliation: number;
}

/** A dry run's figures, before any model call, and the basis each rests on. */
export interface DryRunEstimatesV1 {
  /** Sources scheduled for extraction before any late closure round (`counts.toExtract`). */
  readonly extractionsScheduled: number;
  /** Of them, unchanged sources that call no model when their committed snapshot validates. */
  readonly reuseEligible: number;
  /** One page generation per ownership page: an estimate that may decrease or increase. */
  readonly pagesByCurrentOwnership: number;
  readonly basis: readonly string[];
}

/** How many requests read the scheduled sources with `sectionBytes`, if every one is extracted anew. */
export interface DryRunSectionsV1 {
  /** One per section of each scheduled source; a source that is read whole counts once. */
  readonly requests: number;
  /** Of `requests`, those for reuse-eligible sources: not sent when the source's committed snapshot validates. */
  readonly reuseEligibleRequests: number;
  /** The sources read in more than one section, most requests first. */
  readonly sources: { readonly total: number; readonly items: readonly SectionedSourceV1[]; readonly truncated: boolean };
}

/** One source that is read in sections. */
export interface SectionedSourceV1 { readonly file: string; readonly requests: number; readonly reuseEligible: boolean }

/** A dry-run's whole answer. */
export interface CompileDryRunPlanV1 {
  readonly dryRun: true;
  readonly mode: "classic" | "batch";
  /** What the dry run touched (an honest disclosure, not a guarantee about other processes). */
  readonly access: string;
  readonly rebuildSources: readonly string[];
  readonly selected: readonly SelectedSourceV1[];
  readonly counts: DryRunCountsV1;
  readonly affected: DryRunListV1;
  /** Pages the CURRENT (pre-extraction) ownership of the scheduled sources names, plus reconciliation pages. */
  readonly ownershipPages: DryRunListV1;
  /** The plan's figures and what they rest on (see {@link DryRunEstimatesV1}). */
  readonly estimates: DryRunEstimatesV1;
  /** Only when the plan was asked for with `sectionBytes`. */
  readonly sections?: DryRunSectionsV1;
  /** What the real compile would do first, or why it would refuse (an active batch run, a gate). */
  readonly verdict: string;
  /** What the request limits: a rebuild selection only ADDS work, it never narrows the compile. */
  readonly scope: string;
  /** Costs and expansions the plan cannot price. */
  readonly flags: readonly string[];
  readonly warnings: readonly string[];
}

/** A zeroed set of counts. */
export function zeroDryRunCounts(): DryRunCountsV1 {
  return { listed: 0, new: 0, changed: 0, unchanged: 0, deleted: 0, forced: 0, direct: 0, affected: 0, toExtract: 0, reuseEligible: 0, reconciliation: 0 };
}

/** Cap `values` (sorted) to the plan's list cap. */
export function capped(values: Iterable<string>): DryRunListV1 {
  const all = [...values].sort();
  return { total: all.length, items: all.slice(0, DRY_RUN_LIST_CAP), truncated: all.length > DRY_RUN_LIST_CAP };
}

/** The plan's answer for `sources`: every scheduled source with the number of its sections. */
export function plannedSections(sources: readonly SectionedSourceV1[]): DryRunSectionsV1 {
  const requestsOf = (some: readonly SectionedSourceV1[]): number => some.reduce((sum, { requests }) => sum + requests, 0);
  const long = sources.filter(({ requests }) => requests > 1).sort((a, b) => b.requests - a.requests || (a.file < b.file ? -1 : 1));
  return {
    requests: requestsOf(sources), reuseEligibleRequests: requestsOf(sources.filter(({ reuseEligible }) => reuseEligible)),
    sources: { total: long.length, items: long.slice(0, DRY_RUN_LIST_CAP), truncated: long.length > DRY_RUN_LIST_CAP },
  };
}

/** The expansions and tails no dry run can price. */
const UNPRICED_FLAGS: readonly string[] = Object.freeze([
  "fresh extraction may name concepts that are not pages yet: each adds one page-generation call",
  "fresh extraction may reach further owners (late closure rounds): each adds an extraction and may add pages",
  "the finalize tail (seed pages, link resolution and repair, index and MOC) is not costed; seed pages may call the model",
  "the embeddings refresh (unless --no-embeddings) calls the embedding provider for changed pages and is not costed",
]);

/** The operator consequence of a rebuild selection (and of none). */
export const ADDITIVE_SCOPE = "--rebuild-source adds forced re-extraction of the named sources (and their shared owners); it is NOT a filter: every other new, changed or deleted source is still compiled";
const ORDINARY_SCOPE = "an ordinary compile: every new, changed or deleted source";

/** What the plan's figures rest on. */
const ESTIMATE_BASIS: readonly string[] = Object.freeze([
  "extractionsScheduled is what this plan schedules, not an exact model-call count: a reuse-eligible source calls no model when its snapshot validates, a hard provider failure stops the queued extractions, and late closure rounds can add more",
  "pagesByCurrentOwnership is a pre-extraction estimate from current ownership: it may DECREASE (a re-extracted source can drop a concept, come back empty or fail, so its page is orphaned or frozen without a generation call; a review policy can hold a write) or INCREASE (each new concept adds a generation call)",
]);

/** What `sections` rests on, said only in a plan that has it. */
const SECTIONS_BASIS = "sections.requests assumes that every scheduled source is extracted anew and every answer can be used: a reuse-eligible source sends none when its snapshot validates, an unusable answer is asked for once more unless the endpoint reports it as an error, and that, retries and late closure rounds add requests";

/** What the intent journal means for the plan (read-only health probe; never recovered). */
export interface JournalVerdictV1 { readonly warnings: readonly string[]; readonly refusal: string | null; readonly pending: boolean }

/** The journal's verdict for the project at `root`. */
export async function journalVerdict(root: string): Promise<JournalVerdictV1> {
  const { status } = await journalHealth(root);
  if (status === "pending") return { pending: true, refusal: null, warnings: ["a prior compile did not finish: the real compile first reverts its pending journal batch, which may change pages and this plan"] };
  if (status === "unavailable") return { pending: false, refusal: "refuses before any work: the intent journal is unsafe or unreadable (repair it first; llmwiki lint reports it)", warnings: ["the intent journal is unsafe or unreadable; this plan shows what the compile would do only once it is repaired"] };
  return { pending: false, refusal: null, warnings: [] };
}

/** The verdict once the journal is accounted for: its refusal wins, and a pending batch qualifies the plan. */
function journalAdjusted(verdict: string, journal: JournalVerdictV1): string {
  if (journal.refusal !== null) return journal.refusal;
  return journal.pending ? `${verdict}, after reverting a pending journal batch (which may change this plan)` : verdict;
}

/** The plan with its estimates, scope, journal-adjusted verdict and warnings filled in. */
export function finishPlan(plan: Omit<CompileDryRunPlanV1, "estimates" | "flags" | "dryRun" | "scope">, journal: JournalVerdictV1): CompileDryRunPlanV1 {
  return {
    dryRun: true, ...plan, scope: plan.rebuildSources.length > 0 ? ADDITIVE_SCOPE : ORDINARY_SCOPE,
    verdict: journalAdjusted(plan.verdict, journal), warnings: [...journal.warnings, ...plan.warnings],
    estimates: { extractionsScheduled: plan.counts.toExtract, reuseEligible: plan.counts.reuseEligible, pagesByCurrentOwnership: plan.ownershipPages.total, basis: plan.sections ? [...ESTIMATE_BASIS, SECTIONS_BASIS] : ESTIMATE_BASIS },
    flags: UNPRICED_FLAGS,
  };
}
