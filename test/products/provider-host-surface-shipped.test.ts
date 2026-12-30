/**
 * @file test/products/provider-host-surface-shipped.test.ts
 * @description The COMPLETE public runtime export surface of the distributed
 * artifact, pinned name and KIND, name by name.
 *
 * A DOCUMENTED ROUTE THAT ONLY WORKS IN A CHECKOUT IS NOT A ROUTE. Every test in
 * this repository imports repository source, so nothing noticed when the
 * provider-hosting documentation told operators to import a PRIVATE workspace
 * package that `npm pack` never contained — following the instructions produced
 * ERR_MODULE_NOT_FOUND while the suite stayed green. This reads `dist/`, which
 * is what an installed operator actually reaches.
 *
 * IT IS AN ALLOWLIST, NOT A SPOT CHECK, AND THAT APPLIES TO KIND AS WELL AS TO
 * NAME. Two earlier versions named a handful of exports: first a presence check
 * over five constructors, then a callability check over the same five. Both
 * refuse only the cases someone thought to enumerate — the second passed while
 * `devGrantScope` was replaced by a non-callable constant, because that name was
 * not one of the five. Pinning every export's NAME and its runtime KIND closes
 * the class instead of the two instances: an export added, removed, or changed
 * from a function to a value fails here, so altering the public surface has to
 * be a decision recorded in this table rather than a side effect of an edit
 * somewhere else.
 *
 * RUNTIME EXPORTS ONLY, and that is a deliberate boundary rather than an
 * oversight. Types erase at build, so `dist/index.js` carries exactly what an
 * operator can call; the `.d.ts` surface is far larger and changes with every
 * legitimate type addition, so pinning it would produce a control that fails
 * constantly and gets suppressed. What breaks an operator's import is a missing
 * or uncallable VALUE, which is what this pins.
 */

import { existsSync } from "node:fs";
import path from "node:path";
import boundary from "../../scripts/public-boundary/manifest.json";
import { SDK as DIST } from "../fixtures/built-dist.js";
import { describe, expect, it } from "bun:test";


/**
 * Every value `llmwiki` exports, with the `typeof` an operator gets, sorted.
 *
 * Editing a line here is a public API change. The provider-hosting constructors
 * are in this table because an operator's provider module can only import what
 * the published package exports, and can only USE what it exports as a function
 * — that pair is the whole reason this file exists.
 */
const PUBLIC_RUNTIME_EXPORTS: Readonly<Record<string, string>> = {
  ArtifactVerifyUnavailableError: "function",
  // The host execution API exposes the runner and its stable refusal type.
  CompilerOperationError: "function",
  runCompilerOperation: "function",
  // A host compile that waits for its answers, with the ids and the check of the answers a host saves.
  COMPILER_STEP_CONTRACT: "number",
  checkCompilerAnswer: "function",
  compilerRequestId: "function",
  runCompilerStep: "function",
  // What an SDK host checks before it relies on an option.
  PromptLimitError: "function",
  SDK_FEATURES: "object",
  // D-ENSURE-CODE (P6.3d): a companion publishes an experiment program with the SAME
  // create-only, durable, confined write the platform uses — the primitive and its two
  // typed refusals are public so the companion never hand-rolls a weaker one.
  AtomicWriteCollisionError: "function",
  AtomicWriteCommittedCleanupError: "function",
  atomicWrite: "function",
  // D-BACKEND-PACKAGING (P6.3d): a packaged backend launches a provider through the
  // platform's own entrypoint resolution and launch environment.
  providerLaunchEnv: "function",
  resolveProviderEntrypoint: "function",
  // D-DEMO-HOST v3 (P6.3d): a provider install verifies the expanded tree digest with
  // the platform's canonical encoding, so the payload builder outside the checkout
  // computes the SAME digest the installer checks.
  canonicalBytes: "function",
  canonicalDigest: "function",
  DEV_PROVIDER_BOUNDS: "object",
  // The out-of-band trusted-write grant predicate a coordinator asserts at
  // start-time (P6.3c) — the SAME primitive the artifact executor gates on.
  isTrustedWriteGranted: "function",
  // The generic confined capped reader a coordinator re-reads retained evidence
  // through (P6.3c) — the SAME confinement proof the page/artifact readers use.
  readConfinedCappedBuffer: "function",
  // The authenticated operation-bundle applied-state observation a coordinator
  // binds to the exact bundle digest (P6.3c-2b) before recording a stage checkpoint.
  observeOperationBundle: "function",
  LifecycleTransitionError: "function",
  LifecycleTransitionUnavailableError: "function",
  LockUnavailableError: "function",
  PrincipalAuthorityError: "function",
  ProviderUnavailableError: "function",
  QueueFullError: "function",
  RelationEndpointError: "function",
  RelationWriteDeniedError: "function",
  RelationsRequireProfileError: "function",
  StagingRequiresProfileError: "function",
  UnknownProviderError: "function",
  // Public source attestation (approved public surface allocation): the refusal an `attestPageSources` caller catches.
  AttestationRefusedError: "function",
  // Product workflow drivers bind the installed process definition and explicit
  // workspace at creation, then enforce that same authority on later commands.
  WorkflowProcessAuthorityError: "function",
  WorkflowRefusalError: "function",
  HumanInputValidationError: "function",
  HOST_DECLARED_CONTRACT_SET: "object",
  acquireMutationLockBlocking: "function",
  approveHumanGateInteractively: "function",
  artifactPaths: "function",
  assertCurrentWorkflowProcessAuthority: "function",
  assertProductDigest: "function",
  assertProductOperationOutputCurrent: "function",
  assertProductStageOutputCurrent: "function",
  assertRunOwnership: "function",
  assertRunWorkspace: "function",
  captureVerifiedMemberArtifact: "function",
  refuseWorkflow: "function",
  startProductWorkflow: "function",
  // The viewer's bare-slug resolution pair, exported so a product package's
  // citation renderer applies the viewer's OWN semantics (slugified target →
  // concept/query precedence → alias fallback) rather than approximating them.
  collectViewerPages: "function",
  confineUnderRoot: "function",
  createVerifierRegistry: "function",
  currentActorIdentity: "function",
  defaultHostCompatibility: "function",
  formatArtifactRef: "function",
  isSlugSafe: "function",
  loadNonDefaultProfile: "function",
  loadProfile: "function",
  memberLeafPath: "function",
  mintVerifierReceipt: "function",
  parseArtifactRef: "function",
  parseOperationsPack: "function",
  predecessorChainRoot: "function",
  readArtifactMemberBytes: "function",
  readLiveTargetDigest: "function",
  readRun: "function",
  readVerifiedArtifactBody: "function",
  recomputeCompositionLock: "function",
  recomputePackageDigest: "function",
  recomputeRuntimeAuthorityDigest: "function",
  releaseLock: "function",
  resolveArtifactRef: "function",
  resolveConfinedPrivateDir: "function",
  resolveCurrentStage: "function",
  resolveGateChallenge: "function",
  // The generic public viewer constructor (P9.1) — owns snapshot construction so a
  // product operator entry starts the viewer with an injected live projection provider
  // WITHOUT deep-importing snapshot building. Generic: no product vocabulary in core.
  startViewer: "function",
  // The pure wikilink canonicalizer and the version of its rules.
  canonicalizeWikilinks: "function",
  CANONICALIZE_WIKILINKS_ALGORITHM_VERSION: "number",
  startWorkflowLocked: "function",
  transitionLifecycle: "function",
  verifierImplementationDigest: "function",
  // The generic active-profile digest observation (P9.2) — a product operator entry binds
  // its live verified-stage projection to the SAME profile digest core computes, without
  // importing the internal profile loader. Generic: reads whatever profile is installed.
  activeProfileDigest: "function",
  // The generic confined byte-fetch primitive, exported so a product package's
  // acquisition adapter (P8a arXiv) reaches the network through ONE pinned,
  // SSRF-confined, byte-capped seam rather than dialing sockets itself.
  confinedFetch: "function",
  confinedFetchRequest: "function",
  createWiki: "function",
  derivePinForPayload: "function",
  ensureConfinedDirectory: "function",
  devEffectiveGrantRequest: "function",
  devGrantScope: "function",
  devModelInvokeAuthority: "function",
  devProviderInvocation: "function",
  devSourceReadAuthority: "function",
  hostModelQuoteDigest: "function",
  installDevProvider: "function",
  issueDevProviderGrant: "function",
  // READ-ONLY durable-run observation for product-package SDK helpers (AS-3 P3):
  // locate/enumerate run manifests, read a sealed input / one evidence leaf /
  // an authenticated record, classify a recorded execution owner's liveness.
  // No run writer is exported — a package observes runs.
  classifyExecutionOwnerLiveness: "function",
  locatePreparationManifest: "function",
  // The non-scanning run read layered on an already-located manifest (P6.3c-2c(2b)):
  // a durability-repair coordinator observes the crashed run's inventory ONCE.
  readPreparationRunForManifest: "function",
  parseFrontmatter: "function",
  // The preparation manifest's self-excluded content digest — a coordinator (P6.3c)
  // authenticates a located manifest against a run's authenticated manifestDigest.
  preparationManifestDigest: "function",
  readPreparationEvidenceBytes: "function",
  readPreparationInitialInput: "function",
  resolveAuthorizedProviderPaths: "function",
  resolveBareSlug: "function",
  resolvePreparationRun: "function",
  runPreparation: "function",
  scanPreparationInventory: "function",
  scaffoldConfinedDirectories: "function",
  slugify: "function",
  // Allocated local SDK entry points and their scale errors.
  ScaleDowngradeError: "function",
  ScaleGateError: "function",
  ScaleRefusalError: "function",
  adoptProjectFormat2: "function",
  exportToFile: "function",
  initWiki: "function",
  openDiskScopedProject: "function",
  openFederation: "function",
  openOriginalsProject: "function",
  openProject: "function",
  openTieredProject: "function",
  registerProject: "function",
};

/** Allocated portable client functions by shipped entry. */
const PORTABLE_RUNTIME_EXPORTS = {
  "dist/index.js": {
    openProject: "function",
    registerProject: "function",
  },
  "packages/llmwiki-core/dist/index.js": {
    openPagedProject: "function",
    openProject: "function",
    registerProject: "function",
  },
  "packages/llmwiki-core/dist/compiler-cli.js": {
    openCommandSession: "function",
    pagedSurface: "function",
    portableSurface: "function",
    projectApplyCommand: "function",
    projectApprovalShowCommand: "function",
    projectApproveCommand: "function",
    projectCandidatesListCommand: "function",
    projectCandidatesShowCommand: "function",
    projectCapabilitiesCommand: "function",
    projectDeferredCommand: "function",
    projectExportCommand: "function",
    projectFederationApplyCommand: "function",
    projectFederationApproveCommand: "function",
    projectFederationGroupCommand: "function",
    projectFederationLinksCommand: "function",
    projectFederationProposeCommand: "function",
    projectFederationQualityCommand: "function",
    projectFederationQueueCommand: "function",
    projectFederationReadCommand: "function",
    projectFederationReviewCommand: "function",
    projectFederationSearchCommand: "function",
    projectFormatAdoptCommand: "function",
    projectOriginalsAddCommand: "function",
    projectOriginalsExportCommand: "function",
    projectOriginalsReadCommand: "function",
    projectOriginalsStatCommand: "function",
    projectPagesListCommand: "function",
    projectPagesReadCommand: "function",
    projectProposeCommand: "function",
    projectRegisterCommand: "function",
    projectResolveCommand: "function",
    projectScaleCapabilitiesCommand: "function",
    projectScaleOpenCommand: "function",
    projectScalePagesCommand: "function",
    projectScaleSearchCommand: "function",
    projectScopedApplyCommand: "function",
    projectScopedApproveCommand: "function",
    projectScopedCandidatesListCommand: "function",
    projectScopedCandidatesShowCommand: "function",
    projectScopedCapabilitiesCommand: "function",
    projectScopedCoverageCommand: "function",
    projectScopedProposeCommand: "function",
    projectScopedStatusCommand: "function",
    projectSearchCommand: "function",
    projectSourceAddCommand: "function",
    projectStatusCommand: "function",
    projectTicketIssueCommand: "function",
    projectTiersApplyCommand: "function",
    projectTiersApproveCommand: "function",
    projectTiersPromoteCommand: "function",
    projectTiersReviewCommand: "function",
    projectTiersSearchCommand: "function",
    projectTiersTriageCommand: "function",
    projectViewCommand: "function",
    startPortableViewer: "function",
  },
} as const;

/** The built artifact's exports, as a name-to-kind table. */
async function shippedExports(): Promise<Record<string, string>> {
  // `npm run build` is a gate step, so a missing artifact means the suite ran
  // out of order rather than that an export is absent.
  expect(existsSync(DIST), "dist/index.js is missing; run npm run build").toBe(true);
  const shipped = await import(DIST) as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(shipped).sort().map((name) => [name, typeof shipped[name]]),
  );
}

describe("the distributed artifact's public surface", () => {
  it("exports EXACTLY the pinned names, each with its pinned kind", async () => {
    // One assertion covers both directions: a missing or extra key fails, and so
    // does a name that survives as the wrong kind — a function demoted to a
    // constant, or a type-only re-export that leaves an operator's call broken.
    expect(await shippedExports()).toEqual(PUBLIC_RUNTIME_EXPORTS);
  });

  it("ships NO provider backend implementation", async () => {
    // The contract is a type and erases at build; an exported CONSTRUCTOR would
    // mean the published package launches providers, which is the decision this
    // design leaves to the operator. This does NOT detect a backend under an
    // unrelated name — the pinned table above is what refuses additions. It
    // states the intent for whoever edits that table.
    const backendish = Object.keys(PUBLIC_RUNTIME_EXPORTS).filter((n) => /backend/i.test(n));
    expect(backendish).toEqual([]);
  });

  it("pins portable client exports by entry and excludes internal runtime symbols", async () => {
    // Retain the original name-family guard so a new portable command requires
    // an explicit allowlist decision. The boundary manifest supplies the internal exclusions.
    const portable = /^(openProject|registerProject|startSimulatedHost|openPagedProject|openCommandSession|startPortableViewer|portableSurface|pagedSurface|project[A-Z]\w*Command)$/u;
    for (const [entry, expected] of Object.entries(PORTABLE_RUNTIME_EXPORTS)) {
      const shipped = await import(path.resolve(entry)) as Record<string, unknown>;
      const names = Object.keys(shipped);
      const actual = Object.fromEntries(
        names.filter((name) => portable.test(name)).map((name) => [name, typeof shipped[name]]),
      );
      expect([entry, actual]).toEqual([entry, expected]);
      expect([entry, names.filter((name) => boundary.internal.forbiddenSymbols.includes(name))])
        .toEqual([entry, []]);
    }
  });
});
