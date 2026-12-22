# llmwiki

[![CI](https://img.shields.io/github/actions/workflow/status/atomicstrata/llm-wiki-compiler/ci.yml?branch=main&logo=github&label=CI)](https://github.com/atomicstrata/llm-wiki-compiler/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/llm-wiki-compiler?logo=npm&label=npm)](https://www.npmjs.com/package/llm-wiki-compiler)
[![docs](https://img.shields.io/badge/docs-llmwiki.atomicstrata.ai-blue)](https://llmwiki.atomicstrata.ai)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

<!-- Maintainers: keep this LLMWiki Cloud status banner in this slot, between the badges and the intro, on every release. It is not tied to a version or date. -->
<p align="center"><a href="https://wiki.atomicstrata.ai/#beta-access"><img src="docs/images/llmwiki-cloud-banner.png" alt="LLMWiki Cloud — Invite-only beta. Join the free beta." width="100%"></a></p>

## What llmwiki does

llmwiki turns your notes, PDFs, transcripts, and web pages into a local Markdown wiki. It links related topics and cites the original sources so you and your AI agents can check where an answer came from.

Run it on macOS, Linux, or Windows. [Quick start](#quick-start)

## New in 1.7.0 — Native Windows support

You can now run llmwiki on Windows without WSL. We tested Node.js 24 on NTFS with the full test suite and package checks. For filesystem requirements and limitations, see [Windows notes](docs/installation.mdx#platform-limitations). Use Linux for untrusted projects.

Install by exact version: `npm install --global llm-wiki-compiler@1.7.0`. The supporting packages are pinned to the same version.

- **Web ingest is public-only by default.** `llmwiki ingest <url>` now refuses private and loopback destinations, including on redirects, and limits downloads to 32 MiB, five redirects and 30 seconds. For a trusted intranet site, pass its exact origin with `--allow-private-origin <origin>` (SDK: `allowedPrivateOrigins`). `quickstart` and MCP cannot grant that exception. Scripts that ingest private addresses must add the flag. [Upgrade notes](CHANGELOG.md#security-and-upgrade-notes).
- **More providers.** `nodecode`, `atlara` and `hopscotch`. llmwiki uses each for chat and tool calls only, so disable embedding refreshes or choose a separate embedding provider. [Provider setup](docs/configuration/providers.mdx).
- **Viewer on every interface.** `llmwiki view --host 0.0.0.0 --allow-lan` works, with repeated `--allowed-host <name>` for names you control. [Viewer docs](docs/cli/view.mdx).
- **Changed sources withdraw what they no longer support.** Default bounded compilation asks which previous concepts a changed source no longer supports, and only an explicit answer rebuilds shared pages or orphans pages with no remaining sources. `--no-pages-limit` compilation is distinct and unchanged: it stays exhaustive, so omitting a prior concept still withdraws it.
- **Fixes.** Digits-only SRT captions are kept, CRLF-frontmatter pages get their orphan marker, and oversized chunks no longer split an emoji's surrogate pair (affected chunks can be re-embedded at the next embedding refresh).
- **Existing wikis need no migration.** Back up a wiki you care about first. Compilation prompt version is now `v8`.

[What's in 1.7.0](#current-release) · [Changelog](CHANGELOG.md#170---2026-12-22)

## New in 1.6 — Grow your wiki on one machine.

`1.6.0` is the previous stable release. Record how large you expect a wiki to become, and llmwiki prepares a matching layout on the same machine, with a resumable batch compile for the largest one. Both are optional: a wiki with no expected-scale record keeps the simple local layout unchanged. Existing wikis need no migration.

**Try it without an API key:** `llmwiki proof` builds a small sample wiki and shows a fact and its source lines coming back through the same retrieval path agents use. It demonstrates evidence retrieval on a sample. It is not model-free compilation, and it does not verify how large a wiki you can build.

- **Choose the size you expect.** Set `--expected-size` or `--expected-documents` when creating a wiki, or change the estimate later with `llmwiki scale set`. A small wiki with no estimate keeps the familiar local layout. Larger local layouts prepare files on the same machine; they do not deploy a service or require another computer. [Scale and catalog](#expected-scale-on-one-machine).
- **Serve MCP over HTTP.** `llmwiki serve --http <port>` publishes the MCP server at `127.0.0.1:<port>/mcp` for a proxy or tunnel, with an optional bearer token, and `--read-only` registers only tools that never write a project file. [Serve docs](docs/cli/serve.mdx).
- **Prove retrieval with no credentials.** `llmwiki proof` uses no API key and makes no model calls; see [`llmwiki proof`](docs/cli/proof.mdx).
- **More providers.** `runcrate` and `morse` providers, an AssetFeed embeddings example, and `LLMWIKI_ANTHROPIC_TOOL_CHOICE=auto` for Anthropic models that reject forced tool selection, such as Claude Sonnet 5.5.
- **Better ingest.** A URL that serves a PDF is read as a PDF, web pages convert to cleaner Markdown, and `LLMWIKI_MAX_SOURCE_CHARS` raises the 100,000-character source limit. Ingest now refuses blank PDFs, binary bodies and login-prompt pages instead of saving them.
- **For SDK hosts.** `runCompilerOperation` runs compile and strict read-only query with your own model callbacks, and opt-in usage receipts report observed model usage to a host that runs `llmwiki` as a child process.
- **Review integration changes.** Ingest, SDK source delete and `schema init` now take the project lock. `ScaleReadiness` adds `restoring`, and hand-written full `WikiCore` or `Wiki` implementations need `compileReport`, `scale` and `catalog`. See the [changelog](CHANGELOG.md#160---2026-12-09) for the precise behavior and limits.
- **Less work at startup.** The CLI loads command implementations only when needed, profile schema validation is compiled ahead of time, and compile, lint and status reuse a page's read when the file is unchanged.
- **Upgrade an existing wiki without a storage migration.** The expected-scale record is optional. Published-1.5.0 fixture tests cover unchanged original file bytes and read fields across the local layouts, but they do not establish compatibility for every historical wiki. Back up an important wiki before upgrading and verify it with your own CLI or SDK integration.
- **Bun for contributors, Node for users.** Repository builds and tests use Bun and `bun.lock`; the installed CLI and SDK still run on Node.js 24 or newer.

[What's in 1.6.0](CHANGELOG.md#160---2026-12-09) · [Changelog](CHANGELOG.md)

## New in 1.5 — Wiki behavior separated from storage.

`1.5.0` is the previous stable release.

- **Same wiki, cleaner foundation.** Compilation, retrieval and review now describe what they need from storage instead of touching files directly. Your existing wiki keeps its layout and works as before, with no migration.
- **Converse gateways.** Use a bearer-authenticated Converse endpoint as your provider.
- **Pages that fit the source.** `llmwiki compile --no-pages-limit` drops the fixed concept count.
- **A viewer that keeps up.** `llmwiki view` refreshes after a compile without a restart and reads its port from `LLMWIKI_VIEW_PORT`.

[What's in 1.5.0](CHANGELOG.md#150---2026-10-19) · [Changelog](CHANGELOG.md)

## New in 1.4 — Review answers before publishing.

Review generated answers and their citations before they become pages, approve a batch of pages in one operation, and trace an answer back to the pages that informed it. [Release notes](https://github.com/atomicstrata/llm-wiki-compiler/releases/tag/v1.4.0) · [Upgrade guide](docs/guides/sdk-upgrade.mdx)

## New in 1.3 — A fresh look for your wiki.

Meet Scientific Clay, with soft surfaces and rounded typography, and Minimal, which follows your system’s light or dark setting. Switch instantly between four themes, including Nebula Light and Dark.

<table>
  <tr><th>Scientific Clay</th><th>Minimal</th></tr>
  <tr>
    <td width="50%"><a href="docs/images/viewer-scientific-clay.png"><img src="docs/images/viewer-scientific-clay.png" alt="Knowledge compilation page in Scientific Clay, with soft lavender surfaces and rounded typography" /></a></td>
    <td width="50%"><a href="docs/images/viewer-minimal.png"><img src="docs/images/viewer-minimal.png" alt="The same populated Knowledge compilation page in Minimal, following the system light setting" /></a></td>
  </tr>
</table>

The same page in a demonstration wiki. Click either screenshot for a closer look.

Recursive source folders, path exclusions, project-specific compile instructions, and storage for larger embedding indexes.

### New in 1.2 — Explore your records and their evidence.

Browse profile-defined categories, declared fields, connected records, provenance, and supporting source passages in the local viewer.

### New in 1.1 — Publish and share domain templates.

Create signed template distributions, discover them through explicitly trusted catalogs, and install or update them with compatibility checks.

### New in 1.0 — Configurable Lifecycle Profiles.

**Build a knowledge system around the way you work.** Define your records, relationships, review gates, and workflows in one validated profile. Start with AutoSci for research or Newsroom for editorial work, or create your own.

[Explore Configurable Lifecycle Profiles →](docs/concepts/configurable-lifecycle-profiles.mdx)

---

## How llmwiki works

Compile raw sources into an interlinked, citation-traceable markdown wiki that agents and humans can browse, query, lint, export, and reuse. The default profile preserves the classic concepts-and-queries layout; optional profiles add domain-specific types and workflows without adding domain branches to the compiler.

llmwiki implements the [LLM Wiki](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f) pattern: instead of re-discovering knowledge from raw files at query time, compile it once into durable pages that accumulate structure, provenance, review state, and retrieval metadata over time.

## When to use this repo

Use llmwiki when you need a persistent knowledge base from raw material:

- Compile papers, notes, READMEs, transcripts, PDFs, images, or web pages into typed wiki pages.
- Give agents a stable, citation-aware context pack instead of a pile of loose files.
- Keep generated knowledge auditable with source citations, review queues, freshness checks, and quality gates.
- Browse the result locally, query it from the CLI, expose it over MCP, or embed it through the SDK.
- Exchange compiled knowledge with other tools using Open Knowledge Format (OKF), JSON, JSON-LD, GraphML, Marp, and `llms.txt`.

Do not use llmwiki as a general static-site generator, a heavy ontology database, or a replacement for ad-hoc search over fast-changing raw logs. It is strongest when source knowledge is worth compiling, reviewing, and reusing.

## What you get

- **Compiled wiki, not chunks.** A two-phase LLM pipeline extracts concepts, then generates typed pages: `concept`, `entity`, `comparison`, and `overview`.
- **Configurable Lifecycle Profiles.** A fail-closed `.llmwiki/profile.json` can declare entity schemas, typed relations, lifecycle state machines, transition requirements, workflows, artifacts, connectors, content tiers, and retrieval policy.
- **Installable domain templates.** `llmwiki template init autosci` creates a research project with papers, ideas, experiments, manuscripts, evidence artifacts, workflows, and Crossref import. `newsroom` demonstrates the same machinery for editorial work.
- **Runtime trust gates.** Relation, evidence, artifact, and human/agent gates are enforced by the write path rather than left as prompt conventions; standing lint detects drift after the fact.
- **Citation-traceable output.** Paragraphs and claims cite source files and line ranges, and `llmwiki lint` validates the links.
- **Hybrid retrieval.** Semantic chunk search, BM25 reranking, and wikilink graph expansion build compact evidence packs for queries and agents.
- **Local viewer.** `llmwiki view` opens a read-only browser UI with search, page metadata, graph exploration, source-freshness badges, and citation chips.
- **Review policy.** Generated pages can be auto-held for review when confidence, contradiction, schema, or provenance rules trip.
- **Freshness repair.** `llmwiki lint` and `llmwiki next` surface stale/orphaned pages; `llmwiki refresh --stale` repairs changed knowledge without compiling unrelated new sources.
- **Eval harness.** `llmwiki eval` reports health score, a per-page health distribution that flags the worst pages, wikilink-graph health, citation coverage/precision, corpus stats, regression deltas, and optional judge-model citation support.
- **MCP server.** `llmwiki serve` exposes ingest, compile, query, lint, read, status, eval, context-pack, and OKF exchange tools to MCP-compatible agents.
- **SDK.** `createWiki({ root })` drives ingest, compile, query, context, status, export, eval, and OKF import/export from TypeScript without shelling out.
- **Open Knowledge Format exchange.** Export and import OKF bundles for portable, markdown-native knowledge exchange. External OKF imports are staged through the review queue by default; trusted bundles can be written live explicitly.
- **Other portable exports.** Export JSON, JSON-LD, GraphML, Marp slides, and `llms.txt` for downstream systems.
- **Provider portable.** Anthropic, Claude Agent SDK local login, OpenAI Codex CLI local login, OpenAI-compatible servers, Ollama, GitHub Copilot, Atlas Cloud, OrcaRouter, Runcrate, Morse, Nodecode, Atlara, Hopscotch, Converse-compatible gateways, and local OpenAI-compatible runtimes.

## Configurable Lifecycle Profiles (CLP)

CLP turns llmwiki's knowledge compiler into a reusable substrate for domain-specific knowledge systems. A validated `.llmwiki/profile.json` is the single contract for:

- typed entities, fields, and directed relations;
- lifecycle states, transition evidence, and trust gates;
- multi-stage workflows and declared actions;
- hash-pinned artifacts and first-party connector bindings; and
- content tiers and retrieval behavior.

These rules are enforced by the runtime, not left as prompt conventions. The CLI, SDK, MCP server, viewer, context builder, lint, status, export, and OKF exchange surfaces all operate from the same profile contract. Invalid profiles and writes that bypass a declared gate fail closed.

CLP is backward-compatible by construction: a project without `.llmwiki/profile.json` uses the built-in default concepts-and-queries profile and preserves the pre-1.0 behavior. You can start three ways — scaffold your own profile, install a built-in or local template, or install a signed template from a trusted tap:

```bash
# author your own profile, one entity type at a time
llmwiki profile init research --entity paper

# or install a built-in or local declarative template
llmwiki template list
llmwiki template inspect autosci
llmwiki template init autosci

llmwiki profile validate
llmwiki workflow list
```

`autosci` is a practical research system with papers, ideas, experiments, manuscripts, evidence artifacts, workflows, and Crossref ingestion. `newsroom` applies the same generic machinery to articles, desks, bylines, and editorial workflows. Templates contain configuration and examples, never executable plugin code.

Templates can also be distributed securely. Publishers build signed, offline distributions with `llmwiki template publish` — Ed25519 signing, key rotation, and package revocation — and verify them with `template publish verify`. Consumers add explicitly trusted taps, discover and inspect signed catalogs, and install or update templates with continuity, revocation, and compatibility checks enforced under lock.

Read the [CLP concept guide](docs/concepts/configurable-lifecycle-profiles.mdx), follow the [AutoSci research workflow](docs/guides/autosci-research-workflow.mdx), or explore the [Newsroom editorial workflow](docs/guides/newsroom-editorial-workflow.mdx).

## Karpathy's LLM Wiki pattern

Andrej Karpathy described the LLM Wiki pattern as a way to turn raw material into compiled knowledge that future agents can reuse. llmwiki is a concrete compiler for that pattern.

The key shift is moving work from query time to compile time. Traditional RAG repeatedly retrieves raw chunks and asks the model to reconstruct relationships for each question. llmwiki first turns sources into typed, interlinked pages with citations, metadata, and review state. Queries, context packs, exports, and MCP tools then operate over that compiled artifact.

That makes llmwiki useful when knowledge should compound: concepts shared across sources become one page, saved answers become future context, stale pages can be detected and repaired, and agents can consume a stable evidence pack instead of re-reading the same raw files from scratch.

See [`docs/concepts/karpathy-pattern.mdx`](docs/concepts/karpathy-pattern.mdx) for the deeper explanation.

## Agent decision guide

Use llmwiki for a reusable corpus of documents, research, or project knowledge.
Start with `wiki_status` and `get_context_pack` when you need evidence for your
own reasoning. A one-off file read or live web search does not need a wiki.

The npm package includes an [Agent Skill](skills/llmwiki/SKILL.md). See the
[MCP setup guide](docs/guides/mcp-agent-integration.mdx) for installation.
The MCP Registry identifier is `io.github.atomicstrata/llmwiki`; the npm package
is `llm-wiki-compiler` and the executable is `llmwiki`.

Choose the entry point that matches the task:

| Goal | Use |
|---|---|
| Create a wiki from one source and inspect it | `llmwiki quickstart <source>` |
| Start a typed research or editorial project | `llmwiki template list`, then `llmwiki template init autosci\|newsroom` |
| Inspect or validate the active domain contract | `llmwiki profile show` and `llmwiki profile validate` |
| Run a declared lifecycle workflow | `llmwiki workflow list`, then `llmwiki workflow start <id>` |
| Write or verify a profile-declared artifact | `llmwiki artifact write ...` and `llmwiki artifact verify <ref>` |
| Import external records through a connector | `llmwiki connector list`, then `llmwiki connector run <id> --input key=value` |
| Add more files or URLs | `llmwiki ingest <url-or-file>` |
| Compile or recompile changed sources | `llmwiki compile` |
| Add project-specific writing guidance | [`llmwiki compile --instructions ./SOUL.md`](docs/cli/compile.mdx#project-instructions); pass the option on each instructed compile |
| Remove a bad source and its derived pages | `llmwiki rm <source>` |
| Hold generated pages for human approval | `llmwiki compile --review` or review policy config |
| Ask grounded questions | `llmwiki query "question"` |
| Save an answer back into the wiki | `llmwiki query "question" --save` |
| Build an evidence pack for another agent | `llmwiki context "<task>" --json` or MCP `get_context_pack` |
| Inspect the compiled knowledge base | `llmwiki view --open` |
| Check broken links, citations, confidence, freshness, and quality | `llmwiki lint` and `llmwiki eval` |
| Repair stale compiled pages | `llmwiki refresh --stale --dry-run`, then `llmwiki refresh --stale` |
| Drive llmwiki from an agent | `llmwiki serve --root <project>` |
| Drive llmwiki from TypeScript | `createWiki({ root })` |
| Export for another system | `llmwiki export --target <format>` |
| Export an Open Knowledge Format bundle | `llmwiki export --target okf --out <dir>` |
| Import an Open Knowledge Format bundle | `llmwiki import --okf <dir> --dry-run`, then review/approve |

## Quick start

```bash
npm install -g llm-wiki-compiler

export ANTHROPIC_API_KEY=sk-...
# or choose another provider:
# export LLMWIKI_PROVIDER=openai
# export OPENAI_API_KEY=sk-...

llmwiki quickstart ./notes.md
llmwiki query "what are the key ideas?"
llmwiki view --open
```

`quickstart` ingests one source, compiles pages, and opens the viewer. Inside an existing project, run `llmwiki next` when you want the safest next action.

To start with a domain model instead of the default concepts-and-queries layout:

```bash
mkdir research-wiki && cd research-wiki
llmwiki template inspect autosci
llmwiki template init autosci
llmwiki profile validate
llmwiki workflow list
```

Template installation is for a new or empty typed project. It materializes the chosen profile into `.llmwiki/profile.json`; normal project loading never depends on a template registry or lockfile.

## Demo

Try it on any article or document:

```bash
mkdir my-wiki && cd my-wiki
llmwiki quickstart https://en.wikipedia.org/wiki/Andrej_Karpathy
llmwiki query "What terms did Andrej coin?"
```

The [`examples/basic/`](examples/basic/) directory includes a small pre-generated wiki you can inspect without an API key.

## Core commands

| Command | What it does |
|---|---|
| `llmwiki ingest <url-or-file>` | Fetch a URL or copy a local file into `sources/`. |
| `llmwiki ingest-session <path>` | Import exported Claude, Codex, or Cursor sessions into `sources/`. |
| `llmwiki quickstart <source>` | Ingest, compile, and optionally open the viewer in one step. |
| `llmwiki compile` | Incrementally extract concepts and generate wiki pages. |
| `llmwiki rm <source> [--dry-run]` | Delete a source and the concept pages derived exclusively from it. |
| `llmwiki refresh --stale [--dry-run]` | Recompile changed owners of stale pages and clean selected orphaned ownership. |
| `llmwiki template list\|inspect\|init` | Discover and install validated declarative profile templates. |
| `llmwiki profile init\|show\|validate\|diff` | Create a minimal profile, inspect it, validate it, or assess profile changes. |
| `llmwiki workflow ...` | Discover and drive profile-declared workflows, stages, gates, and outputs locally, retaining run state between invocations. |
| `llmwiki artifact write\|verify` | Write trusted profile-declared artifacts and verify hash-pinned references. |
| `llmwiki connector list\|run` | Discover first-party connectors and stage external records for review. |
| `llmwiki review list/show/approve/reject` | Inspect and manage held candidates. |
| `llmwiki query "question" [--save]` | Ask questions against the compiled wiki, optionally saving the answer. |
| `llmwiki context "<prompt>" --json` | Build a citation-aware evidence pack for agents. |
| `llmwiki view [--open]` | Start the read-only local browser viewer. |
| `llmwiki status [--json]` | Report page/source counts, stale and orphaned pages, pending work, and state health. |
| `llmwiki lint` | Validate wiki structure, citations, links, metadata, and freshness. |
| `llmwiki eval [--suite fast\|full]` | Measure wiki quality and optional citation support. |
| `llmwiki export --target <format>` | Export the wiki to portable formats, including Open Knowledge Format (`okf`). |
| `llmwiki import --okf <dir> [--dry-run] [--trusted]` | Import an Open Knowledge Format bundle, staged for review by default. |
| `llmwiki serve --root <dir>` | Start the MCP server over stdio, or over HTTP with `--http <port>`. |

Full command docs live in [`docs/cli/`](docs/cli/).

## Open Knowledge Format

llmwiki is an Open Knowledge Format (OKF) producer and consumer. OKF is a Google Cloud initiative for sharing compiled knowledge as portable markdown files with structured frontmatter.

```bash
llmwiki export --target okf --out ./dist/okf
llmwiki import --okf ./dist/okf --dry-run
llmwiki import --okf ./dist/okf
```

OKF import is intentionally review-first: untrusted bundles become review candidates, not live wiki pages. The importer preserves foreign OKF metadata, stores llmwiki provenance under `x-llmwiki`, and re-exports imported pages honestly after local edits, including safe original nested paths.

See [`docs/guides/open-knowledge-format.mdx`](docs/guides/open-knowledge-format.mdx), [`docs/cli/export.mdx`](docs/cli/export.mdx), and [`docs/cli/import.mdx`](docs/cli/import.mdx).

## What llmwiki creates

A project has raw inputs in `sources/`, compiled markdown in `wiki/`, and compiler state under `.llmwiki/`:

```text
sources/
  raw source files
wiki/
  concepts/      compiled pages
  queries/       saved answers
  <entity>/      profile-declared typed pages
  graph/         typed relation and audit-event stores
  outputs/       derived workflow projections
  index.md       generated TOC
.llmwiki/
  profile.json   active domain contract
  template-lock.json  advisory install provenance
  config.json    review policy and source selection
  schema.json    page-kind/cross-link policy
  state.json     source hashes and ownership
  candidates/    held review candidates
  workflows/     signed workflow run state
  eval/          quality history and thresholds
artifacts/       hash-pinned profile-declared files and manifests
log.md           activity journal
```

Compiled pages are plain markdown with YAML frontmatter, plus enough metadata for agents to reason about citations, freshness, confidence, contradictions, and review state. See [`docs/concepts/wiki-model.mdx`](docs/concepts/wiki-model.mdx).

Sources are top-level Markdown files by default. Opt into [nested source folders and exclusions](docs/cli/compile.mdx#nested-source-folders) in project config. Excluding a compiled source retires its contribution on the next ordinary compile without deleting the source file.

## Agent integration

### MCP

Run:

```bash
llmwiki serve --root /path/to/wiki-project
```

MCP clients can ingest sources, compile, query, search pages, read pages, lint, run eval, inspect status, request context packs, and exchange OKF bundles. Read-only tools work without provider credentials; LLM-backed tools validate provider credentials at call time. The `run_eval` tool runs its fast suite without a provider; its full suite (which LLM-judges citation support) requires one.

See [`docs/guides/mcp-agent-integration.mdx`](docs/guides/mcp-agent-integration.mdx).

### SDK

```ts
import { createWiki } from "llm-wiki-compiler";

const wiki = createWiki({ root: "/path/to/wiki-project" });
await wiki.ingest({ source: "./notes.md" });
await wiki.compile();
const answer = await wiki.query({ question: "What changed?" });
```

See [`docs/guides/sdk.mdx`](docs/guides/sdk.mdx). `llm-wiki-compiler` is the
supported entry point; its scoped supporting packages are implementation
dependencies. The local workflow engine and an application's own coordinator
are two tiers, not a migration path: `llmwiki workflow` runs a profile-declared
workflow through local invocations with persisted state between sessions.
An external coordinator calls the same SDK without using local workflow
execution methods; the supporting engine dependency remains installed. See
[SDK package selection](docs/guides/sdk-packages.mdx),
[SDK upgrade notes](docs/guides/sdk-upgrade.mdx), and
[When to use the local engine](docs/cli/workflow.mdx#when-to-use-the-local-engine).

## Configuration

Minimum requirement: Node.js 24 or newer.

The default provider is Anthropic:

```bash
export ANTHROPIC_API_KEY=sk-...
```

Provider selection is environment-driven:

| Provider | Typical setup |
|---|---|
| Anthropic | `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` |
| Claude Agent SDK | Local Claude Code login, `LLMWIKI_PROVIDER=claude-agent` |
| OpenAI Codex CLI | Local Codex login / ChatGPT subscription, `LLMWIKI_PROVIDER=codex-agent`; explicit embedding provider required |
| OpenAI-compatible | `LLMWIKI_PROVIDER=openai`, `OPENAI_API_KEY`, optional `OPENAI_BASE_URL` |
| Converse-compatible gateway | `LLMWIKI_PROVIDER=converse`, explicit `LLMWIKI_MODEL`, `LLMWIKI_CONVERSE_BASE_URL`, and `LLMWIKI_CONVERSE_API_KEY`; separate embedding provider required when enabled |
| Ollama | `LLMWIKI_PROVIDER=ollama`, `OLLAMA_HOST` |
| GitHub Copilot | `LLMWIKI_PROVIDER=copilot`, `GITHUB_TOKEN=$(gh auth token)` |
| Atlas Cloud | `LLMWIKI_PROVIDER=atlascloud`, `ATLASCLOUD_API_KEY` |
| OrcaRouter | `LLMWIKI_PROVIDER=orcarouter`, `ORCAROUTER_API_KEY` |
| Runcrate | `LLMWIKI_PROVIDER=runcrate`, `RUNCRATE_API_KEY`; separate embedding provider required when enabled, or set `LLMWIKI_EMBEDDINGS=off` |
| Morse | `LLMWIKI_PROVIDER=morse`, `MORSE_API_KEY`; separate embedding provider required when enabled, or set `LLMWIKI_EMBEDDINGS=off` |
| Nodecode | `LLMWIKI_PROVIDER=nodecode`, `NODECODE_API_KEY`; separate embedding provider required when enabled, or set `LLMWIKI_EMBEDDINGS=off` |
| Atlara | `LLMWIKI_PROVIDER=atlara`, `ATLARA_API_KEY`; separate embedding provider required when enabled, or set `LLMWIKI_EMBEDDINGS=off` |
| Hopscotch | `LLMWIKI_PROVIDER=hopscotch`, `HOPSCOTCH_API_KEY`; separate embedding provider required when enabled, or set `LLMWIKI_EMBEDDINGS=off` |

See [`docs/configuration/providers.mdx`](docs/configuration/providers.mdx) and [`docs/configuration/environment-variables.mdx`](docs/configuration/environment-variables.mdx).

## Quality and safety model

llmwiki is designed for auditable generated knowledge:

- **Review before write.** Use `compile --review` or `.llmwiki/config.json` review policy to hold risky pages as candidates.
- **Profile floors are runtime checks.** Field contracts, lifecycle transitions, relation counts, evidence, and artifact requirements are enforced across page, lifecycle, workflow, import, and approval write surfaces.
- **External connector data is untrusted.** First-party connectors use confined fetches and stage fenced review candidates; approval is pinned to the exact body the operator reviewed.
- **Artifacts are content-addressed evidence.** Artifact reads and writes are path-confined, size-capped, schema-checked, and verified against hash-pinned references.
- **Fail-closed config.** Invalid review-policy config aborts compile instead of silently disabling review.
- **Source confinement.** Source snippets and import/export paths are confined to the project.
- **Freshness is explicit.** Pages can be fresh, stale, orphaned, or unverified; stale pages are flagged and repairable. The JSON export is active-page-only: it carries freshness for live pages (`fresh`/`stale`/`unverified`); computed-orphaned pages (all sources deleted) surface only as lint and viewer signals and are dropped from the export.
- **Imported compiled knowledge is staged by default.** External bundles go through the review queue unless explicitly trusted.
- **CI gates are supported.** `llmwiki lint` and `llmwiki eval` can enforce quality thresholds.

See [`docs/configuration/review-policy.mdx`](docs/configuration/review-policy.mdx), [`docs/troubleshooting/stale-pages.mdx`](docs/troubleshooting/stale-pages.mdx), and [`docs/guides/ci-quality-gates.mdx`](docs/guides/ci-quality-gates.mdx).

## Scale and what works

llmwiki is still early software, but it is no longer a toy pipeline for a handful of notes.

- **Incremental compilation** skips unchanged sources when possible. Unchanged contributors to affected pages reuse compatible extraction snapshots; missing or incompatible snapshots can require fresh LLM extraction.
- **Parallel compile** runs concept extraction and page generation concurrently under a configurable cap (`--concurrency` / `LLMWIKI_COMPILE_CONCURRENCY`), cutting wall-clock on large compiles.
- **Chunk-level embeddings** narrow large wikis before BM25 reranking and graph expansion.
- **Content-hash-aware embedding updates** avoid recomputing vectors for unchanged pages and chunks.
- **Batch embedding** sends page and chunk vectors to the provider in batches rather than one request at a time, cutting latency on cold starts and large refreshes.
- **Binary embedding storage** automatically handles stores above the 64 MiB JSON limit; smaller stores can opt in. Binary selection persists, and retrieval still loads the index into memory. See [limits, recovery and downgrade guidance](docs/configuration/environment-variables.mdx#embedding-storage).
- **Cached citation judgements** make repeated `eval --suite full` runs cheaper.
- **Lexical fallback** keeps query/context workflows usable when the active provider has no embedding endpoint.
- **Prompt budgeting and ingest truncation metadata** make large sources explicit instead of silently pretending they fit.

The current sweet spot is a durable project or domain wiki: research folders, codebase docs, team handbooks, standards, design notes, decision logs, or curated source packs. The less ideal fit is a high-churn firehose where raw search is enough and compiled structure would go stale faster than it can be reviewed.

### Expected scale on one machine

Release `1.6.0` adds optional commands for projects you expect to
grow large. Small local wikis can keep the existing layout without an
expected-scale record.

- `llmwiki init --expected-size 256MiB` (or `--expected-documents`) records an
  expected scale and prepares a matching single-machine layout. It is a
  planning target, not verified capacity, and it provisions nothing beyond
  files on this machine: no service, container or second computer.
- `llmwiki scale` inspects, changes and resumes that layout. Lowering the
  estimate keeps a larger active layout; scale-down is a separate explicit
  operation. `llmwiki catalog` pages, reconciles, verifies, backs up and
  restores the indexed stores.
- On that layout, with its segmented compile state prepared, `llmwiki compile`
  runs as a bounded, resumable batch run. It needs `--no-embeddings` and does
  not support `--review` or `--no-pages-limit`. There is no `--dry-run` or
  `--rebuild-source`.
- Compiling still needs a model you configure, for example a local
  OpenAI-compatible server. None is bundled.

After changing expected scale, check `llmwiki scale status`. Dependent
mutations stay blocked while preparation is pending, parked or unavailable;
`llmwiki scale prepare` resumes an unfinished preparation.

See [Scale and catalog](docs/cli/scale.mdx) and the
[changelog](CHANGELOG.md#160-rc1---2026-11-23). No performance or capacity figure is
claimed for large corpora.

## Documentation

The full docs site source is in [`docs/`](docs/):

- Start here: [`docs/introduction.mdx`](docs/introduction.mdx)
- Quickstart: [`docs/quickstart.mdx`](docs/quickstart.mdx)
- Installation: [`docs/installation.mdx`](docs/installation.mdx)
- Karpathy's LLM Wiki pattern: [`docs/concepts/karpathy-pattern.mdx`](docs/concepts/karpathy-pattern.mdx)
- How the compiler works: [`docs/concepts/how-it-works.mdx`](docs/concepts/how-it-works.mdx)
- Wiki model: [`docs/concepts/wiki-model.mdx`](docs/concepts/wiki-model.mdx)
- Configurable Lifecycle Profiles: [`docs/concepts/configurable-lifecycle-profiles.mdx`](docs/concepts/configurable-lifecycle-profiles.mdx)
- AutoSci research workflow: [`docs/guides/autosci-research-workflow.mdx`](docs/guides/autosci-research-workflow.mdx)
- Newsroom editorial workflow: [`docs/guides/newsroom-editorial-workflow.mdx`](docs/guides/newsroom-editorial-workflow.mdx)
- Profile templates: [`docs/configuration/profile-templates.mdx`](docs/configuration/profile-templates.mdx)
- CLI reference: [`docs/cli/`](docs/cli/)
- Open Knowledge Format: [`docs/guides/open-knowledge-format.mdx`](docs/guides/open-knowledge-format.mdx)
- MCP integration: [`docs/guides/mcp-agent-integration.mdx`](docs/guides/mcp-agent-integration.mdx)
- SDK: [`docs/guides/sdk.mdx`](docs/guides/sdk.mdx)
- SDK packages and upgrade notes: [`docs/guides/sdk-packages.mdx`](docs/guides/sdk-packages.mdx), [`docs/guides/sdk-upgrade.mdx`](docs/guides/sdk-upgrade.mdx)
- Architecture and ownership boundaries: [`ARCHITECTURE.md`](ARCHITECTURE.md)
- Atomic Memory bridge: [`docs/guides/atomic-memory-bridge.mdx`](docs/guides/atomic-memory-bridge.mdx)

Preview the docs locally with Node 24:

```bash
cd docs
volta run --node 24 npx mint dev --port 3001
```

## Current release

**Stable release `1.7.0`:** Native Windows qualified on Node.js 24 with NTFS by a full hosted-CI suite and packing checks, public-only web ingest by default with `--allow-private-origin` for trusted internal sites, the Nodecode, Atlara and Hopscotch providers, wildcard viewer binds with `--allow-lan` and `--allowed-host`, explicit withdrawal of concepts a changed source no longer supports, and fixes for numeric SRT captions, CRLF orphan markers and Unicode chunk boundaries. LLMWiki Cloud, a separate hosted service built on the open-source compiler, is in beta by invitation; [join the free beta](https://wiki.atomicstrata.ai/#beta-access).

```bash
npm install --global llm-wiki-compiler@1.7.0
```

The supporting packages are pinned to the same version and install with it. The MCP Registry entry `io.github.atomicstrata/llmwiki` is updated for a stable release after its npm release. Existing projects need no migration; read the [upgrade notes](CHANGELOG.md#security-and-upgrade-notes) for the web-ingest change and the [Windows limits](docs/installation.mdx#platform-limitations).

**Released `1.6.0`:** Expected-scale layouts and a paged catalog for wikis you expect to grow, batch compile, an experimental portable project path, `llmwiki serve --http` and `--read-only`, `llmwiki proof`, the Runcrate and Morse providers, `LLMWIKI_ANTHROPIC_TOOL_CHOICE`, `LLMWIKI_MAX_SOURCE_CHARS`, PDF and Markdown fidelity for web ingest, opt-in usage receipts, `runCompilerOperation`, generated wikilinks that resolve in Obsidian (`canonicalizeWikilinks`), and a faster CLI.

**Released `1.5.0`:**

- **Wiki behavior is separated from local file I/O.** The code that decides what a wiki does, such as which sources changed, what a page links to, or whether a review candidate can be approved, used to open, lock and rename files inline. Those rules now work through focused storage boundaries, and the current local-disk layout is their first implementation. Locking, atomic writes, path confinement, symlink handling and recovery stay in the local implementation. For you, nothing changes: the same directory layout, file formats, defaults, and CLI, SDK and MCP entry points, with no migration or storage setting. This is groundwork for alternative storage and for testing wiki logic independently of the disk; it does not add hosted storage, a remote backend, role-based permissions, or a public storage-plugin API. See [`ARCHITECTURE.md`](ARCHITECTURE.md#storage-separation).
- **Converse gateway provider.** `LLMWIKI_PROVIDER=converse` connects to a bearer-authenticated endpoint speaking the Converse protocols, with streaming and structured extraction. Its AWS protocol packages are optional and load only when you select it. See [provider setup](docs/configuration/providers.mdx).
- **`--no-pages-limit` extraction.** `llmwiki compile --no-pages-limit` removes the requested 3–8 concepts per source, so a source yields the pages it supports.
- **Viewer refresh and port.** `llmwiki view` rebuilds its snapshot in the background after a compile, stops refreshing cleanly on close, and reads `LLMWIKI_VIEW_PORT` when `--port` is not given.
- **Correctness fixes.** Wikilink markup in an extracted concept name no longer creates a duplicate page, and GPT-6 Luna models work with the OpenAI provider. MCP wiki tools keep progress output off the stdio protocol stream, and a named pipe in `sources/` no longer hangs freshness checks.
- **Prompt version `v7`.** Every newly generated page records prompt version `v7`, including pages from default runs. Unchanged sources are not recompiled by upgrading alone.

Existing projects needed no migration; the [upgrade notes](CHANGELOG.md#150---2026-10-19) cover the prompt-version change and the opt-in Converse dependencies.

**Released `1.4.2`:** Fixes `llmwiki compile` with the `codex-agent` provider and carries the `1.4.0` features: answer review before publishing, batch approval, extraction reuse, page-level answer citations, and the split-package SDK with matching supporting dependencies.

Experimental artifact types and workflow statuses can require source updates; read the [SDK upgrade notes](docs/guides/sdk-upgrade.mdx) before upgrading from `1.3`. See the [1.4.0 release summary](https://github.com/atomicstrata/llm-wiki-compiler/releases/tag/v1.4.0) and [changelog](CHANGELOG.md) for migration details, contributor credits, and limits.

**Released `1.3.0`:**

- Four viewer themes, with Scientific Clay as the new default and Minimal following your system setting. Saved light/dark preferences migrate to Nebula Light/Dark.
- Recursive source discovery, literal path exclusions, and explicit project-specific compile instructions.
- Bounded binary storage for larger embedding indexes, configurable completion budgets, and protected gateway request extensions.
- OrcaRouter embedding routing, retryable rule-language changes, and a public test type-check ratchet.

See the [1.3.0 release summary](https://github.com/atomicstrata/llm-wiki-compiler/releases/tag/v1.3.0) and [changelog](CHANGELOG.md) for migration details, contributor credits, and limits.

**Released `1.2.0`:**

- Profile-aware viewer with document categories, record relationships, provenance, source previews, verified local artifact access, responsive navigation and fitted graphs.
- Additional providers and OpenAI-compatible reasoning-model controls, independent embedding configuration, and SDK embedding opt-out.
- Optional Sources sections and additive SDK system policies with prompt-change invalidation and per-page provenance.
- Shared-page recovery after source removal, citation line-list fixes, and conservative abbreviated-wikilink repair.

Windows path fixes are included, and Windows support is still under validation. Use a supported Linux environment for untrusted projects; see [#217](https://github.com/atomicstrata/llm-wiki-compiler/issues/217).

**Released `1.1.0`:**

- Template distribution ecosystem: publishers author signed, offline distributions with `template publish init | add | build | rotate | revoke` (Ed25519 signing, key rotation, package revocation) and verify them with `template publish verify`.
- Consumers configure explicitly trusted template taps, discover and inspect signed catalogs, and install or update templates with continuity, revocation, and compatibility checks under lock.
- `llmwiki status` command: a readable snapshot of page and source counts, last compile, stale and orphaned pages, pending changes, the review queue, active profile, and state-file health.

**Released `1.0.0`:**

- Configurable Lifecycle Profiles across CLI, SDK, MCP, viewer, context, lint, status, export, and profile-aware OKF exchange.
- Built-in `autosci` and `newsroom` templates, typed workflows and actions, first-class artifacts, typed relations and runtime lifecycle gates, plus a hardened first-party connector substrate with Crossref.
- Typed-page semantic search and retrieval controls, batch embeddings, parallel compile, and fail-closed state recovery.

See [`CHANGELOG.md`](CHANGELOG.md) for release history.

## Companion: Atomic Memory

llmwiki and [Atomic Memory](https://github.com/atomicstrata/atomicmemory) are complementary open context infrastructure:

- **llmwiki** compiles source material into durable, inspectable knowledge.
- **Atomic Memory** gives agents runtime memory that is searchable, scoped, correctable, and inspectable.

Use them independently or together. The [`@atomicmemory/llmwiki`](https://github.com/atomicstrata/atomicmemory/tree/main/packages/llmwiki) bridge imports `llmwiki export --target json --project-id <id>` as durable memory records.

## Contributing

Contributions are welcome. If llmwiki is missing something you need, open an issue or PR and describe the workflow you are trying to support - need-driven improvements are often the best ones. If you want to contribute more generally, roadmap items are a good place to start. For larger changes to core compile, review, import/export, or retrieval semantics, please start with an issue or design discussion so we can align on the contract first.

For repository development, use the Bun version pinned in `package.json` (currently `1.4.2`). Dependencies are locked in `bun.lock`, and tests use `bun:test`. Node.js 24 or newer is still required for installed-package checks.

Install dependencies and run the code-change checks from the repository root:

```bash
bun install --frozen-lockfile
bunx tsc --noEmit
bun run typecheck:tests
bun run build
bun run test
bun run fallow:ci
```

For packaging or export changes, also run `bun run test:pack`, which checks the packed packages in fresh installed consumers.

See [`CONTRIBUTING.md`](CONTRIBUTING.md).

## License

MIT

## Disclaimer

No LLMs were harmed in the making of this repo.
