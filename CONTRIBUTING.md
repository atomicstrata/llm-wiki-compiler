# Contributing to llmwiki

Thanks for your interest in contributing! This guide covers the fork-and-PR workflow we use for all contributions.

## Getting Started

1. **Fork** the repository on GitHub
2. **Clone** your fork locally:
   ```bash
   git clone https://github.com/<your-username>/llm-wiki-compiler.git
   cd llm-wiki-compiler
   ```
3. **Install dependencies:**
   ```bash
   bun install
   ```
4. **Create a feature branch:**
   ```bash
   git checkout -b feature/<your-feature-name>
   ```

## Branch Naming

- `feature/<name>` — new features
- `fix/<name>` — bug fixes

## Development

### Working across packages

Use the Bun version pinned in `package.json` and run installation, build and
test commands from the repository root. Bun workspaces link the supporting
packages automatically; `bun run build` builds core, local workflows and the
public facade in order. You do not need to publish packages or open multiple
PRs for one feature.

Applications import `llm-wiki-compiler`. Its public scoped dependencies,
`@atomicstrata/llmwiki-core` and `@atomicstrata/llmwiki-local-workflows`, expose
internal composition contracts, not separately supported application APIs.
Their filesystem directories remain `packages/llmwiki-core` and
`packages/llmwiki-local-workflows`.

Put knowledge and authority changes in the relevant `src/` subsystem, local
execution in `src/local-workflows/`, shared host contracts in
`src/local-workflow-host/`, and public composition in `src/sdk/` or `src/index.ts`.
See [package ownership](docs/guides/sdk-packages.mdx) for the boundaries.
After building, use `bun run test:pack` for packaging or export changes; it
checks an installed consumer outside workspace aliases.

### Build and Test

```bash
bun run build    # Compile TypeScript
bun run test         # Run all tests
bun run dev      # Watch mode for development
```

**Test speed on macOS:** `bun run test` runs through `scripts/run-tests.mjs`,
which puts the suite's temporary files on a RAM disk for the run and detaches
it afterwards. The durable write paths fsync every file they touch, and macOS
fsync costs about 10 ms per call on the system disk. Set
`LLMWIKI_TEST_RAMDISK=0` to use the normal temp directory. Other platforms are
unaffected. Arguments pass through to `bun test`:
`bun run test test/viewer-server.test.ts`.

**Test cost in calls:** `bun run test:profile` runs the suite and counts each
test file's filesystem calls and subprocess spawns, including those of the CLI
processes it starts. Counts do not move with machine load the way wall time
does, so `test-call-counts.json` holds every file to its count: a file that
makes more calls than its baseline fails the run. After making code cheaper,
run `bun run test:profile --update` and commit the lower baseline; raising a
file's count is a deliberate edit to the JSON. The report also shows CPU per
test file, split between the file's own process and the CLI processes it
spawns. To see where one file's calls come from, run
`bun run test:profile --sites test/preparations/pack-journeys.test.ts`.

**Automatic checks via git hooks:**

After `bun install`, husky wires up hooks that run automatically:

- **pre-commit** — `fallow` (codebase health) and `bunx tsc --noEmit` (type check)
- **pre-push** — `bun run build` and `bun run test`

If a hook fails, fix the underlying issue rather than bypassing with `--no-verify`. Use `fallow fix --yes` to auto-fix unused exports, then address remaining issues manually.

You can also run the full suite manually:

```bash
bunx tsc --noEmit   # Type-check
bun run typecheck:tests # Type-check tests against the per-file baseline
bun run build       # Build
bun run test            # Tests
bunx fallow          # Codebase health (dead code, duplication, complexity)
bun run fallow:ci   # Run fallow scoped to changes since origin/main (matches CI args)
```

**A note on `bun run fallow:ci`:** the `codebase-health` job in CI passes `--changed-since <PR-base-sha>` so it scopes analysis to the diff. `bun run fallow:ci` mirrors that locally by computing the merge-base between `HEAD` and the canonical main branch. The script prefers `upstream/main` when an `upstream` remote is configured (the fork workflow), and falls back to `origin/main` for direct clones. To make sure the comparison uses the canonical main from atomicmemory/llm-wiki-compiler:

```bash
# One-time setup on your fork
git remote add upstream https://github.com/atomicstrata/llm-wiki-compiler.git
```

Without an `upstream` remote on a fork checkout, the script compares against your fork's `origin/main`, which can drift from the canonical main and miss findings CI will catch.

There is also one known parity gap that no flag closes: fallow's clone-detection occasionally returns different results across platforms (CI Linux x64 vs macOS arm64). When CI flags a clone you can't reproduce locally, dedupe by intent and re-push — it's not a bug in your branch.

### Code Style

- Follow the conventions in `CLAUDE.md`
- **File size limit:** 400 lines (excluding comments). Refactor if exceeded.
- **Function size limit:** 40 lines (excluding comments and catch/finally blocks).
- Use TypeScript with proper types — avoid `any`.
- Include JSDoc comments on all exported functions and at the top of each file.
- Write meaningful variable and function names that reveal purpose.

### Writing Tests

- Place tests in the `test/` directory
- Use Vitest (already configured)
- Tests should not depend on timing or external services
- Keep test files under 400 lines; split if needed

### Test Type-checking

Vitest runs tests but does not check their TypeScript types. Run
`bun run typecheck:tests` as well. It checks nested tests, fixtures, and imported
production code without emitting JavaScript or declarations. TypeScript is
pinned so the recorded diagnostics are comparable across machines.

The existing backlog is recorded per file in `test-typecheck-baseline.json`.
New errors fail, including errors in previously clean files; reducing errors in
another file does not provide an allowance. When you fix an existing error, run
`bun run typecheck:tests:update` and include the reduced baseline in your PR.
That command refuses increases. To see diagnostic locations and messages, run
`bunx tsc -p tsconfig.test.json`; this raw command also reports the known backlog.

The `test-typecheck` CI job compares the proposed baseline with the PR's base
commit, so editing an allowance upward cannot hide a new failure. To reproduce
that comparison locally, run `bun run typecheck:tests -- --base-ref origin/main`
(use `upstream/main` for a fork). Compiler-version or configuration changes need
an explicit baseline migration and review; routine updates do not accept them.
`--init` is only for initial baseline creation, not for clearing failures.

`test-typecheck` is required by main's branch protection, alongside
`codebase-health` and `build-and-test (24)`. Branches must be up to date before
merging. Workflow changes must preserve the required check name or update
branch protection in the same rollout.

## Submitting a Pull Request

1. Push your branch to your fork
2. Open a PR against `main` on this repository
3. In your PR description:
   - Describe **what** the change does and **why**
   - Reference the issue number if applicable (e.g., "Closes #3")
   - Include instructions on how to test the change
4. Ensure CI checks pass

## Review Process

- A maintainer will review your PR within a few days
- Address any requested changes by pushing new commits to your branch
- Once approved, the maintainer will squash-merge your PR

## Questions?

Open an issue or start a discussion — we're happy to help.

## Releasing

There is one release path, and it starts from a checked stage, never from the
source tree.

1. **Stage.** Start from a clean checkout of the candidate commit. Run
   `node scripts/build-public-release.mjs` to build the three public packages
   into `.public-release/stage/`. The stage records hashes for the source
   modules used by the packages, declared build inputs and staged files. Each
   staged `package.json` records the checkout's HEAD as `gitHead`.
2. **Verify.** `node scripts/check-public-boundary.mjs` re-hashes that record
   against the current source, packs each staged package, reads the real
   tarballs, and checks the public surface, dependencies and API shapes
   against the recorded public baseline. It then reports release readiness
   separately: the run exits non-zero while any item in
   `scripts/public-boundary/manifest.json` `openReleaseItems` is open, even
   when every check passes.
3. **Publish.** Only through `.github/workflows/publish.yml`, only after
   release readiness passes, and only with separate, explicit approval. The
   workflow repeats steps 1 and 2 at the exact `public_sha` and publishes the
   exact checked tarballs carried in its hash-verified receipt. Do not repack
   or publish a stage directory by hand.

Publishing from the source tree is refused: `prepublishOnly` of each public
package runs `scripts/refuse-direct-publish.mjs`, which exits non-zero and
points here. Rebuild the stage if a recorded source, build input or staged
file changes after staging.

None of these commands publishes anything, and passing them is not approval
to publish.

### Publishing credentials and order

No npm token is used: do not create one or add an `NPM_TOKEN` secret. Each of
the three packages (`@atomicstrata/llmwiki-core`,
`@atomicstrata/llmwiki-local-workflows` and `llm-wiki-compiler`) needs an npm
Trusted Publisher that trusts this repository, workflow `publish.yml` and the
GitHub environment `npm-release`. The `@atomicstrata` npm organization owns
the two scoped names. A release also needs explicit approval from a
maintainer authorized to publish; green checks are not that approval.

1. Dispatch `publish.yml` (repository event `llmwiki-package-release`, or run
   it by hand) with `public_sha` (a full commit SHA; publication requires it
   on `main`), `version` (equal to every package version at that commit) and,
   for a prerelease, a `dist_tag` other than `latest` (default `next`).
2. For preflight, set `publish: false` explicitly. The workflow defaults to
   `publish: true` when omitted. Preflight may target a candidate branch and
   skips the publish, registry-verify and MCP Registry steps.
3. If a run fails after publishing a dependency, dispatch the same payload
   again. A package already on the registry is skipped only when it holds the
   identical bytes; anything else refuses the whole run.
4. After the npm release, tag that commit `v<version>`, push the tag, and run
   `publish-mcp.yml` with the same `public_sha` and `version`. It refuses
   unless the tag, `main` history, the published version and its `gitHead`
   all match that commit.
