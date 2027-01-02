# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Compile

- Add `runCompilerStep`: a host compile that can wait for its model answers. Each step uses the answers the host has saved and ends by naming the requests that are still open, so no process has to stay alive while a model works. The result is the one an uninterrupted compile makes of the same answers; only an answer with a malformed concept, or with a vector that does not fit in 32-bit numbers, is refused where an ordinary compile can go on. With it come `compilerRequestId`, `checkCompilerAnswer`, `COMPILER_STEP_CONTRACT` and the code `answer_unusable`.
- A `runCompilerOperation` compile that needs vectors for more pages than one compile can make, 5,000 or fewer when their names are very long, is refused with the new code `page_limit_exceeded` before the first page is requested, or, when seed pages or a new embedding model make them too many, before any text is embedded. The error's `pageLimit` has both numbers. Before, such a compile failed with `compile_incomplete` after every model call.
- Add `binaryEmbeddings` and `maxEmbeddingBytes` to `runCompilerOperation` compiles. The first saves the vectors in the smaller binary file, `embeddings.bin`, and leaves no `embeddings.json` next to it; a project that has only the JSON file is converted, and vectors that are still up to date are copied without a model call. The second is the most bytes that file may have: a compile whose vectors would not fit is refused with the code `embedding_limit_exceeded` before any text is embedded. Without the options nothing changes, and `LLMWIKI_BINARY_EMBEDDINGS` still does not affect these compiles. `SDK_FEATURES.binaryEmbeddings` and `SDK_FEATURES.maxEmbeddingBytes` tell whether a version supports them.
- Adding links is much faster in a compile that adds thousands of pages. A page is searched only for titles whose words it contains; the links are the same.

### Providers

- Requests to a hosted gateway, to Ollama, or to an OpenAI-compatible URL you set no longer follow HTTP redirects. Before, a 307 or 308 sent the whole prompt on to the other address, and a 301, 302 or 303 turned the request into an empty one that failed without a clear reason. Now the request stops with a message that says where the redirect points and which setting to correct, or asks you to report it when the gateway's address is built into llmwiki. If your setup relies on a redirect, set the base URL to the final address. This applies to `OPENAI_BASE_URL`, `OPENAI_EMBEDDINGS_BASE_URL`, `OLLAMA_HOST`, `OLLAMA_EMBEDDINGS_HOST`, `ATLASCLOUD_BASE_URL` (also as `ATLAS_CLOUD_BASE_URL`) and `LLMWIKI_EXTRACTION_BASE_URL`. OpenAI's own default endpoint does not change. Thanks to cooldk for the proposal ([#406](https://github.com/atomicstrata/llm-wiki-compiler/issues/406)).

### Fixed

- `llmwiki ingest-session` keeps only the text of ChatGPT messages that contain an image or voice recording. Before, each such part was saved as "[object Object]", which could also become the title. Thanks to gvdnikhil ([#419](https://github.com/atomicstrata/llm-wiki-compiler/pull/419)).
- `stream_options` in `LLMWIKI_OPENAI_EXTRA_BODY` are sent only on streaming requests, because some endpoints refuse them elsewhere, and usage receipts no longer replace them. Thanks to honqusafu-eng ([#421](https://github.com/atomicstrata/llm-wiki-compiler/pull/421)). A value that is neither an object nor `null` is now refused before a chat request is sent.
- `llmwiki ingest-session` passes over a title or first line that cannot name a file, such as one with only emoji, when a later line of the first message can. A conversation of only images or voice recordings, without any text or transcript, is refused with a message that says so.
- `llmwiki ingest-session` no longer fails on a ChatGPT or Cursor export whose title is not text, such as a number. It is treated like an export without a title.
- Interlinks now use the longest title that matches. Before, a page that mentioned "Working Memory" could get `Working [[memory|Memory]]` when both pages exist. A shorter title inside a page's own title is no longer linked either. Thanks to gvdnikhil ([#424](https://github.com/atomicstrata/llm-wiki-compiler/pull/424)).
- Interlinks keep the words the page already has: a mention of "memory" becomes `[[memory|memory]]` and no longer `[[memory|Memory]]`. A new page's title no longer splits a longer title that is already in the wiki, and a changed page gets its links to existing pages also when the same compile adds new ones.

## [1.8.0] - 2026-12-29

Read more kinds of sources, read long ones in sections, and preview a compile
before it costs anything. Existing wikis need no migration, and the compilation
prompt version stays `v8`.

### Upgrade notes

- A hand-written `Wiki` or `WikiCore` mock or implementation must add
  `compileDryRun`, `attestPageSources`, `getSourceOriginal` and `removeSource`.
- `partial-match` is a new context-pack warning code. The `1.7.0` types called
  these codes a closed set, so code that handles each one exhaustively must
  accept it.
- `OPENAI_CUSTOM_HEADERS`, `OPENAI_ORG_ID` and `OPENAI_PROJECT_ID` no longer
  reach providers other than `openai`.
- A custom profile can no longer name a workflow `attest`.
- The published packages no longer carry a `packageManager` field, which only
  this repository's development uses.

See the [SDK upgrade notes](docs/guides/sdk-upgrade.mdx) for details.

### Providers

- `OPENAI_ORG_ID`, `OPENAI_PROJECT_ID` and `OPENAI_CUSTOM_HEADERS` now apply only to the `openai` provider. Before, `atlara`, `atlascloud`, `copilot`, `hopscotch`, `minimax`, `morse`, `nodecode`, `orcarouter`, `runcrate` and `ollama` inherited these settings from the OpenAI client, so the organization, project and custom headers could reach those services, and an `Authorization` line in `OPENAI_CUSTOM_HEADERS` replaced the provider's own key. `OPENAI_ADMIN_KEY` is now also turned off for them as a precaution; chat and embedding requests did not send it. If you relied on `OPENAI_CUSTOM_HEADERS` to add headers for one of these providers, such as for a proxy in front of Ollama, those headers are no longer sent. A key or endpoint made only of whitespace is now refused when the provider is created.
- With `morse` or `nodecode` and no `LLMWIKI_MODEL`, the CLI now warns once per process, unless output is quiet, that the default is an uncensored or abliterated model and names it. The SDK and MCP server do not warn, so pin the model there. The defaults are unchanged. Set `LLMWIKI_MODEL` explicitly; a future release will require it.
- The provider docs now state, in each vendor's own terms, how listed gateways route requests and keep content. Atlara users should turn off its shared compute network before sending private sources. Morse links no longer carry a source parameter. They also show how to use Rapid-MLX as an OpenAI-compatible server, thanks to Raullen Chai ([#361](https://github.com/atomicstrata/llm-wiki-compiler/pull/361)).
- Add four chat gateways: `sidehop` (`SIDEHOP_API_KEY`, default model `glm-5.3`), `kunavo` (`KUNAVO_API_KEY`, `claude-haiku-4-5`), `trustedrouter` (`TRUSTEDROUTER_API_KEY`, `cerebras/gpt-oss-120b`) and `straitly` (`STRAITLY_API_KEY`, `deepseek/deepseek-v4-1-flash-1017`). Select one with `LLMWIKI_PROVIDER` and another model with `LLMWIKI_MODEL`; extracting concepts through one of these gateways needs a model that accepts `tool_choice: "required"`. They serve no embeddings in llmwiki: for `compile`, choose a separate embedding provider or skip the refresh with `--no-embeddings` or `LLMWIKI_EMBEDDINGS=off`. What each service says it keeps is in the provider docs. Thanks to Jordan ([#377](https://github.com/atomicstrata/llm-wiki-compiler/pull/377)), dk ([#346](https://github.com/atomicstrata/llm-wiki-compiler/pull/346)), Joseph Perla ([#371](https://github.com/atomicstrata/llm-wiki-compiler/pull/371)) and Hashim Syed ([#352](https://github.com/atomicstrata/llm-wiki-compiler/pull/352)).

### Review

- `review show` now prints a "Conflicts with other knowledge" section when a proposal's `contradictedBy` names other pages. It names the disputed live concept page, or the concept page the approval would replace, and shows the exact cited source text on both sides. The proposal's own spans say whether their source still matches the hash recorded with the proposal; a live page's spans are never called verified. It makes no model call and changes no page, and it does not say which claim is correct. It shows only conflicts the proposal declares, in either ingest order. Only the section's own values are escaped for the terminal; the rest of the command prints as before. A cited source that is a named pipe no longer hangs `eval --candidates` or this view. `review list` marks proposals that name a conflict, and `review approve` prints `Still live and disputed: <slug>` for disputed concept pages that remain live (`Still on disk but orphaned` for an orphaned page). Connector and imported bodies are not interpreted. `review show` and `review list` also say when a proposal's page changed since it was staged, or was edited since an earlier proposal.

- A compile that fails partway no longer loses pending proposals. A live compile used to remove a page's pending proposal while it was still generating pages, so a later failure, such as a model error, left neither the proposal nor its replacement. It now removes a proposal only after the page that replaces it is written.

### Query and links

- `query` now applies its page limit when the model picks the pages, so a provider that ignores the tool schema can no longer load dozens of pages for one question ([#353](https://github.com/atomicstrata/llm-wiki-compiler/issues/353)). Thanks to Abhishek Sharma ([#362](https://github.com/atomicstrata/llm-wiki-compiler/pull/362)). The page-selection request also states the limit in its tool description, as patricksmithlaravel suggested in the report, in BalderSKY's wording ([#360](https://github.com/atomicstrata/llm-wiki-compiler/pull/360)).

- Add an adjustable query page limit. `llmwiki query` reads at most 5 pages by default. `--pages <n>`, `LLMWIKI_QUERY_PAGE_LIMIT` or the SDK `pageLimit` option sets another limit from 1 to 50; anything else is refused. The flag or option wins over the setting. Above 5, the excerpt and candidate pools grow with the limit, so retrieval can supply that many pages; at 5 or below they are unchanged. `search` and MCP `search_pages` are unaffected. A query warns when the model picked more pages than were read, and when the limit is above 5: each extra page is sent to the model as input, so a question can cost more and get closer to the model's context limit.

- The default Markdown output of `llmwiki context` now quotes the passages semantic search found on each page. Before, only `--json` had them, and the text gave page names, summaries and line numbers. The output is longer; `--top-chunks 0` turns semantic search off, and with it the passages.

- `llmwiki context` and the MCP `get_context_pack` tool fall back to a looser match on the prompt's content terms when strict search, exact slug or title, and semantic retrieval find no page, instead of returning an empty pack. This matters mostly in projects without usable embeddings. The fallback drops common English function words and punctuation (only in this fallback, not in strict search), weights rarer terms higher, and returns pages holding at least two distinct terms (one if the prompt has only one). Such a pack carries a new `partial-match` warning code and scores below any strict match; with line-range citations and no `--include-sources` it also suggests `--include-sources` (MCP: `includeSources`). A question using words the wiki lacks can still return nothing, and an unrelated question can occasionally return a flagged page. Packs found by strict, exact or semantic signals are unchanged, and `--include-sources` stays opt-in. Warning codes can be added within `v1`: a strict parser of `warnings[].code` must accept `partial-match`.

- Qualified wikilinks `[[concepts/<slug>]]` and `[[queries/<slug>]]` resolve to exactly that page in answer citations, review approval, link repair, lint and the viewer. A bare `[[slug]]` still prefers the concept page. SDK `resolveBareSlug` now resolves a slug containing `/` only as an explicit `concepts/` or `queries/` identity.

### Export

- Exported pages now come in the same order whatever the system language. Before, a wiki with Chinese titles exported them first on a Chinese system and last on an English one. Thanks to Zonglin Feng ([#415](https://github.com/atomicstrata/llm-wiki-compiler/pull/415)).

- In an OKF export, a bare link such as `[[shared]]` now leads to the concept page when a saved query has the same slug, as it does in the viewer. Before, the page whose title sorted last won.

- GraphML and JSON-LD exports connect the same pages the viewer does. Links written as `[[concepts/<slug>]]` or `[[queries/<slug>]]`, and links to a declared alias, no longer lose their GraphML edge or point at a JSON-LD id no page has. A link to a page that is not exported, such as one without a title, connects to no other page of the same name. When a concept and a saved query share a slug, the query's node gets its own id instead of a duplicate of the concept's: `queries/<slug>` in JSON-LD and `queries:<slug>` in GraphML. GraphML ids contain only characters its schema allows; a page file name with any other character, such as a space, has it escaped. A page whose file name is only `.md` gets its directory in its id too. All other ids are unchanged. If you match ids with an earlier export, check these cases. Thanks to Abhishek Sharma ([#364](https://github.com/atomicstrata/llm-wiki-compiler/pull/364)).

### Ingest

- `llmwiki ingest <url>` reads a page that is not UTF-8 in the encoding its byte-order mark, `Content-Type` header or `<meta>` tag declares. Such pages (Shift_JIS, GBK, windows-1251 and similar) were refused as binary or saved with replacement characters. A `<meta>` tag that is only text in a script or title is ignored. So is a `utf-16le` or `utf-16be` header on a page served as HTML or XML that starts with an ordinary one-byte doctype or `<html>`, `<head>`, `<meta>`, `<title>` or `<body>` tag. Thanks to Abhishek Sharma ([#363](https://github.com/atomicstrata/llm-wiki-compiler/pull/363)).
- `llmwiki ingest-session` recognises Claude Code transcripts that start with metadata records, such as `queue-operation` or `summary`, instead of rejecting them with "No session adapter recognised the file". Thanks to gvdnikhil ([#390](https://github.com/atomicstrata/llm-wiki-compiler/pull/390)).
- Add `maxSourceChars` to SDK `ingest` and `ingestText`: the most characters of one source to keep, in place of `LLMWIKI_MAX_SOURCE_CHARS` for that call. The default stays 100,000. `SDK_FEATURES.maxSourceChars` tells whether a version supports it.
- Add `llmwiki ingest --pdf-reader docling`: read a local PDF with [Docling](https://github.com/docling-project/docling), if you have installed it, so its tables keep their rows and columns. Page numbers of citations still work. The built-in reader stays the default, and nothing new is installed with llmwiki.
- Put words back together when a PDF splits them with a hyphen at a line end, so "inter-" / "national" is saved, searched and quoted as "international". Ingest a PDF again to update text saved earlier, then compile, because line numbers change.
- Add `wiki.getSourceOriginal(id)` to the SDK: read the original file kept for a source, checked against its SHA-256.
- `llmwiki ingest` reads local spreadsheets (`.xlsx` and `.xlsm`), also through the SDK, `quickstart` and the MCP `ingest_source` tool. Each visible sheet becomes a table, or a list if its cells are widely scattered, with cell addresses, formatted values and formulas. It reads the file directly, with no model call, network access, macros or calculation: a formula shows the result last saved in the workbook, or says that none was saved. Hidden sheets, rows and columns, charts, images and comments are left out and named in the saved source and in a warning. `saxes`, already installed through `jsdom`, is now a direct dependency.
- Add `llmwiki ingest --keep-original`: keep an exact copy of a local file under `originals/`, named by its SHA-256 and recorded in the saved source. Earlier versions stay when the file changes, and removing the source removes its copies.

### Compile

- Add `llmwiki compile --section-bytes <n>` and `sectionBytes` on SDK `compile` and `runCompilerOperation` compiles: a source longer than that many UTF-8 bytes is read in sections, one request each, instead of whole. Each page is written from the sections that name its concept, and citations keep the line numbers of the source. A page of a changed source is dropped only if every section says that it no longer supports it. If no section keeps a page and one of them does not mention it, the source's pages stay as they were and the next compile reads the source again. A dry run with the option counts the requests that reading will take. Ingest still cuts a source at 100,000 characters unless `LLMWIKI_MAX_SOURCE_CHARS` is higher, so ingest a source that was cut again first. Without the option nothing changes. `SDK_FEATURES.sectionBytes` tells whether a version supports it. A source with many pages may need a higher `LLMWIKI_MAX_TOKENS` when it is read again after a change; until then its pages stay as they were.
- The last line of `llmwiki compile` counts every source once. A source that gave no usable answer is counted as failed, not as compiled, and an unchanged source that is used again for a shared page is no longer also counted as skipped. The counts of the SDK and MCP result are unchanged. A batch compile prints its totals as before.
- Add `llmwiki compile --max-prompt-bytes <n>` and `maxPromptBytes` on SDK `compile` and `runCompilerOperation` compiles: the most one request to the chat model may hold, in UTF-8 bytes. Context is left out first and source text last, `leftOut` in the result lists it without its text, and a source that cannot be read whole refuses the compile before that source is sent, with the code `prompt_limit_exceeded`. Without the option nothing changes. `SDK_FEATURES.maxPromptBytes` tells whether a version supports it.
- `runCompilerOperation` compiles accept `rebuildSources`, as SDK `compile` does: read the named sources again and write their pages again, although they have not changed.
- Add `onProgress` to SDK `compile` and to `runCompilerOperation` compiles: a callback that receives the current step and how many of its items are finished, as numbers only. An error in it never affects the compile. `SDK_FEATURES.onProgress` tells whether a version supports it.
- Add SDK `removeSource(id)`: remove a source with every page compiled from it, their vectors and index entries, and its pending proposals, without a model or embedding call. Pages it shared are written again from the other sources by the next compile. Imported drafts and some other proposals are kept; the result names what still mentions the source. It refuses a `local-indexed` project: use `deleteSource` and compile there.
- After a source is removed, compile rewrites the pages it shared from the saved extractions of the remaining sources, instead of extracting those sources again. Pages waiting for a retry are rebuilt the same way. A source is still extracted again if it has no usable saved extraction, or if the saved one records a contradiction with any page. Text that a saved extraction holds is not carried over, because it may repeat what the removed source said: a page rebuilt from saved extractions takes its summary from its own opening sentence and keeps only the tags whose words are in its sources. The other pages of those sources get a new summary and tags the same way, without a model call; their text and all titles stay. Such a compile also shows extraction the titles of existing pages without their summaries.
- Let an SDK host set the times that are recorded, so that a second attempt from the same files sends the model the same requests: `ingestedAt` on `ingest` and `ingestText`, and `compiledAt` on `compile` and `runCompilerOperation`. A time in any other form than `Date.toISOString()` writes is refused. The new `SDK_FEATURES` export says whether a version supports an option. Without these options nothing changes.
- Add `llmwiki compile --dry-run` and SDK `compileDryRun()`: the next compile's plan as JSON with no model call, no credentials and no page, state, candidate or run-store write.
- Add `llmwiki compile --rebuild-source <ids...>` and SDK `rebuildSources`: extract named unchanged sources again without a stored snapshot. The request is additive and is bound to a batch run's identity.
- Add `llmwiki compile --max-concepts <n>` (1–20) and SDK `maxConceptsPerSource`: an explicit per-source budget stated in the prompt and schema, enforced before page generation, and recorded as a prompt modifier. Omitting it changes nothing.
- Add an optional dedicated extraction route (`LLMWIKI_EXTRACTION_MODEL`, `LLMWIKI_EXTRACTION_BASE_URL`, `LLMWIKI_EXTRACTION_API_KEY`, all three or none). Only concept extraction uses it; page writing and embeddings keep their own provider and keys, and the extraction request does not inherit SDK custom headers, admin key, organization or project settings, or `LLMWIKI_OPENAI_EXTRA_BODY`. A partial set fails before any request. The endpoint receives the concept schema as a non-strict JSON `response_format`, and llmwiki validates the reply locally; a refused, truncated or schema-invalid reply fails without retry or fallback. The extraction reuse fingerprint covers the route's model and base URL, never the key, and the active concept budget. With none set, behavior is unchanged.

### Viewer

- A source ingested with `--keep-original` now links to its original file. A PDF
  opens at the cited page; other files are downloaded. Only a viewer bound to
  this computer offers it.
- Citation chips on concept, query and index pages are now links that open the
  source text at the cited lines, as they already were on typed pages. Chips for
  sources in subfolders are links too.
- Opening the cited lines of a source that came from a PDF now also names the
  page of the PDF they came from. It works for PDFs already ingested, unless
  the text was cut off or its page lines were changed.
- Opening the cited lines of a spreadsheet names the sheet and rows they came
  from.
- The viewer's four themes, their fonts and the theme selector now come from
  the `@atomicstrata/themes` package (pinned to 0.3.0; code and styles
  under MIT, fonts under the SIL Open Font License), copied
  into the served assets at build time. Saved theme choices, the default theme
  and the migration of older light/dark preferences are unchanged.
- Nebula Light and Nebula Dark now style workflow run pages with their own
  colors; those pages previously fell back to the Minimal light palette.
- Small status words (warnings, problems, "verified" labels) use darker,
  readable inks. The change is visible in Nebula Light and on workflow run
  pages; decorative borders, fills and large figures keep their accent colors.
- The viewer is easier to use on narrow screens, and search results can be
  closed without losing the query.
- Font files moved from `/assets/fonts/` to
  `/assets/atomicstrata-themes/css/fonts/`.

### Context

- Pages excluded from context (`includeInContext: false`) no longer appear as graph nodes, bridges or edges in `llmwiki context` results. The viewer graph is unchanged.

### Fixed

- `llmwiki eval history --n`, `llmwiki eval judgements --n` and `--score` refuse invalid values with an error. Before, `--n abc` showed every run and `--n -1` left out the oldest. A count is written in digits only, so `--n +2` is refused too. Thanks to lurui1997 ([#411](https://github.com/atomicstrata/llm-wiki-compiler/pull/411)).
- `.vtt` transcripts no longer keep WebVTT markup. A voice tag such as `<v Alice>`, which Microsoft Teams writes, starts a line with `Alice: `. Styling and word-timing tags and cue settings are removed, and character references such as `&amp;`, `&quot;` and `&#38;` are decoded. Ingest a transcript again to update text saved earlier. Thanks to Advaita Gupta ([#388](https://github.com/atomicstrata/llm-wiki-compiler/pull/388)).
- A provider that streams a large reply in many small pieces is decoded in linear time; before, each piece copied everything received so far (#366, thanks to Ciastekbatak). The decoder also accepts plain `Uint8Array` chunks again, which a host backend may hand over.

- **Review proposals no longer overwrite a page edited after staging.** A proposal from `compile --review` (or held by review policy), from `import --okf`, or staged through the SDK or a connector now records the exact live page it was generated against, or that none existed. `review approve` and `review approve-batch` refuse, keeping the page and the proposal, when the page was edited, replaced, deleted or created afterwards. Approving a proposal whose page is unchanged works as before, and proposals staged by an earlier release record no page and are approved as before. Links the tool itself adds to a page do not make a pending proposal stale, and an approval interrupted after its page was written can be retried while the page is exactly what it wrote. `wiki.promoteStagedPage` in the SDK now checks the same recorded page. A plain `compile` that regenerates a page with a stale pending proposal holds the new page for review instead of writing it over the edit, and keeps holding it, through any later regeneration, until the proposal is approved or rejected. `compile --review` re-proposes a stale compile proposal; import, connector and SDK proposals are recovered by rejecting and re-staging (see the review docs). The project lock does not stop an editor, so the check and the write are not atomic.
- A source saved while its extraction was running is no longer lost. `compile` and `compile --review` now record the hash of the text that was extracted, instead of using a later disk hash. The next compile therefore sees the edit as a change and recompiles it. Before, the new hash was recorded against content built from the old text, and the source was skipped as unchanged. A source deleted during extraction in a live compile now compiles from the text that was read, and the next compile treats it as deleted, instead of failing the run with a file-not-found error. A compile that stages proposals (`--review`, a review policy that holds pages, or a page held because of an unresolved edit) still stops with that error and stages no proposal for that source, because review does not persist source state and the next run could not see the deletion.

- On Windows, storage accounting no longer takes two files for one when their NTFS file ids round to the same number; before, it reported storage as unavailable.

### Sources

- Add `llmwiki attest` and SDK `wiki.attestPageSources`: record that an authored page was checked against the exact current versions of its sources. Status, refresh, export, lint and the viewer report attested pages as stale when a source changes, and attestations survive compile (classic and batch) and review writes. Attesting never advances compiler progress, and compile never overwrites an attested page. Removing an attested source keeps the attestation: the page reads stale and its slug stays protected from later compiles.
- `WikiCore` and `Wiki` gain four members: `compileDryRun`, `attestPageSources`, `getSourceOriginal` and `removeSource`. A caller that constructs a complete `WikiCore` or `Wiki` itself (a hand-written mock) or implements either interface must add them to type-check, and coming from `1.5.0` or earlier also `compileReport`, `scale` and `catalog`; callers that receive the object from `createWikiCore` or `createWiki` are unaffected. `attest` is now a reserved top-level verb.

### Development

- Development of this repository uses Bun 1.4.5.
- The release checks work with the GNU tar of Git for Windows. Thanks to Zonglin Feng ([#416](https://github.com/atomicstrata/llm-wiki-compiler/pull/416)).

### Contributors

Thank you to everyone who built this release:

- [@abhiishek-sharma](https://github.com/abhiishek-sharma) (Abhishek Sharma)
  made `query` keep to its page limit (#362), web pages in other encodings
  readable (#363), and graph exports follow qualified and aliased links (#364).
- [@codingfeng-fufu](https://github.com/codingfeng-fufu) (Zonglin Feng) made the
  export order independent of the system language (#415) and the release checks
  work with GNU tar on Windows (#416).
- [@Advaita-G](https://github.com/Advaita-G) (Advaita Gupta) turned WebVTT markup
  into plain text (#388).
- [@gvdnikhil](https://github.com/gvdnikhil) fixed the import of Claude Code
  transcripts that start with metadata records (#390).
- [@lurui1997](https://github.com/lurui1997) (Dru) made the `eval` commands refuse
  invalid counts and scores (#411).
- [@Ciastekbatak](https://github.com/Ciastekbatak) made large streamed replies
  decode in linear time (#366).
- [@HashimSyedUBC](https://github.com/HashimSyedUBC) (Hashim Syed) added the
  Straitly provider (#352).
- [@jperla](https://github.com/jperla) (Joseph Perla) added the TrustedRouter
  provider (#371).
- [@cooldk](https://github.com/cooldk) (dk) added the Kunavo provider (#346).
- [@hotairbag](https://github.com/hotairbag) (Jordan) added the Sidehop provider
  (#377).
- [@raullenchai](https://github.com/raullenchai) (Raullen Chai) added the
  Rapid-MLX example (#361).

Thank you also to [@patricksmithlaravel](https://github.com/patricksmithlaravel)
for reporting that `query` could go over its page limit, with the cause and a fix
(#353), and to [@BalderSKY](https://github.com/BalderSKY) for the wording that
now states the limit to the model (#360).

## [1.7.0] - 2026-12-22

Run llmwiki natively on Windows, and ingest web pages more safely by default.
Web ingestion now refuses private network destinations unless you name a
trusted origin, so review that change if you script `llmwiki ingest <url>`
against an intranet site. Existing wikis need no migration.

### Highlights

- **Native Windows, qualified on one configuration.** A separate Windows CI job
  on a GitHub-hosted runner runs the full test suite, the package-boundary tests
  and all packing checks with Node 24 on NTFS. Windows file identities are kept
  exact, and operations that need a nonzero file ID or a syncable directory
  refuse rather than weaken a check. This qualifies the tested configuration,
  not every Windows setup; see [Windows](#windows) below.
- **Web ingest is public-only by default.** Private and loopback destinations
  are refused, including on redirects. `ingest --allow-private-origin <origin>`
  (or the SDK's `allowedPrivateOrigins`) opts in a trusted internal site.
- **Three new providers.** `nodecode`, `atlara` and `hopscotch`.
- **Viewer on every interface.** `llmwiki view --host 0.0.0.0 --allow-lan` now
  works, with a per-connection allowed-host policy.
- **Changed sources withdraw what they no longer support.** Default bounded
  compilation asks which previous concepts a changed source no longer supports
  and rebuilds or orphans their pages only on an explicit answer.
  `--no-pages-limit` compilation is distinct and unchanged.
- **Hosted option.** LLMWiki Cloud is a separate hosted service built on the
  open-source compiler; it is in beta and access is by invitation. Local use of
  this package does not depend on it. [Join the free beta](https://wiki.atomicstrata.ai/#beta-access).

### Security and upgrade notes

- **Web ingestion rejects private destinations by default.** Before connecting,
  llmwiki checks every DNS answer for the host, pins the connection to a checked
  public address and repeats the check on every redirect. Downloads are limited
  to 32 MiB before and after decompression, five redirects and 30 seconds in
  total; exceeding a limit fails without saving a source. Raising
  `LLMWIKI_MAX_SOURCE_CHARS` does not change these limits. Thanks to @fazralbs
  for reporting this (#336, #340).
- **If you ingest from an internal site,** pass the exact origin (scheme, host
  and port, without a path), for example
  `llmwiki ingest https://docs.internal.example/guide --allow-private-origin https://docs.internal.example`.
  Repeat the flag for each private origin you trust, including redirect
  destinations. The exception applies to that invocation only; `quickstart` and
  the MCP server do not accept it. In the SDK, pass `allowedPrivateOrigins`.
  Scripts that ingested loopback or private addresses without a flag will now
  fail until you add it.
- **Local file inputs are unchanged** and still require callers you trust.
- **Compilation prompt version is now `v8`,** so extraction snapshots made under
  the previous version are not reused when a source needs extracting again. See
  the changed-sources entry below.
- **Back up a wiki you care about before upgrading,** and rerun your own CLI or
  SDK integration before relying on the new release.

### Windows

- **What was exercised.** On a GitHub-hosted Windows runner with Node 24 on NTFS,
  the full hosted suite passed (15,551 passed, 52 skipped, 0 failed), as did all
  five packing checks, six package-boundary tests and the CLI version check. The
  job first requires real file symlinks, directory symlinks and junctions, and
  runs without `continue-on-error`. Thanks to @JGKang92 and @Yuren0312 for the
  Windows reproduction and the original NTFS fix (#325, #327, #341).
- **File identities stay exact.** Atomic writes keep exact 64-bit file IDs through
  temporary file creation, publication, collision checks and crash recovery.
  In simulation, file IDs above 2^53 failed durable publication, collision and
  alias recovery before this fix.
- **Limits.** Windows has no `O_NOFOLLOW`, `O_DIRECTORY` or `O_NONBLOCK` open
  flags, so llmwiki compares exact device and file ID around each use. This
  detects a swapped file or directory; it does not guarantee one cannot happen.
  A filesystem that cannot supply a nonzero file ID is refused, and a strict
  durable write refuses when its directory cannot be opened and synced. File
  IDs are filesystem specific and Windows does not guarantee they stay unique or
  unchanged over time. Other Windows versions, other filesystems and other Node
  versions were not qualified. Keep using Linux for untrusted projects. This does not close
  [#217](https://github.com/atomicstrata/llm-wiki-compiler/issues/217).

### Added

- **Nodecode provider.** `LLMWIKI_PROVIDER=nodecode` sends chat and tool calls to
  [Nodecode](https://nodecode.ai/docs/cyber)'s OpenAI-compatible endpoint using
  `NODECODE_API_KEY`, with `nodecode-cyber-v1` as the default model.
  `LLMWIKI_MODEL` overrides it. llmwiki does not send embeddings to Nodecode;
  disable embedding refreshes or choose a separate embedding provider. Thanks to
  @ThomShark (#324).
- **Atlara provider.** `LLMWIKI_PROVIDER=atlara` sends chat and tool calls to
  Atlara's hosted endpoint using `ATLARA_API_KEY`, with `DeepSeek-V4.1-Flash` as
  the default model. `LLMWIKI_MODEL` overrides it. This integration does not run
  a model locally; disable embedding refreshes or choose a separate embedding
  provider because Atlara embeddings are not supported by llmwiki. Thanks to
  @sachinkrgarg (#330).
- **Hopscotch provider.** `LLMWIKI_PROVIDER=hopscotch` sends chat and tool calls
  to Hopscotch's OpenAI-compatible router using `HOPSCOTCH_API_KEY`, with
  `z-ai/glm-5.3` as the default model. `LLMWIKI_MODEL` overrides it. llmwiki's
  Hopscotch adapter handles chat and tool calls only; disable embedding refreshes
  or choose a separate embedding provider. Thanks to @robpalumbowow (#339).
- **Wildcard viewer binds.** `llmwiki view --host 0.0.0.0 --allow-lan` (or `::`)
  accepts the actual address and port each connection reaches; repeated
  `--allowed-host <name>` flags additionally allow exact names you control.
  The SDK accepts the same names through `allowedHosts`. Wildcard literals are
  no longer accepted as Host headers, including for SDK callers. Specific binds
  keep their existing policy, and loopback-only features stay off on wildcard
  binds. Thanks to @HeyImBG (#284, #329).

### Changed

- **Web ingestion** rejects private destinations by default; see the security
  notes above.
- **Windows file checks** compare exact filesystem identity around portable
  file and directory operations; see the Windows notes above.

### Fixed

- **Changed sources.** Default bounded compilation now asks which previous concepts a
  source no longer supports. Explicit withdrawals rebuild shared pages from the
  remaining sources or mark pages without contributors as orphaned. An omitted,
  malformed or contradictory answer preserves the previous assignments and marks
  the source for retry. Thanks to @BalderSKY (#342, #344), and to @bregydoc for
  pointing out that an omitted concept is not necessarily unsupported. Exhaustive
  `--no-pages-limit` compilation is distinct and unchanged: omitting a prior
  concept there still withdraws it.
- **Numeric SRT captions.** Transcript ingestion now keeps lines that contain
  only digits, such as a year or score, while still removing cue numbers.
  Thanks to @HeyImBG (#337).
- **CRLF orphan markers.** Compilation now marks orphaned concept pages whose
  frontmatter uses Windows-style CRLF line endings, preserving those line endings.
  Pages without an opening frontmatter fence are left unchanged rather than
  having an orphan marker inserted after a separator in the body. Thanks to
  @HeyImBG (#333).
- **Unicode chunk boundaries.** Hard cuts in oversized paragraphs no longer
  separate the two UTF-16 units of an emoji or another supplementary character.
  Affected chunks can have different content hashes and be re-embedded during
  a later embedding refresh. This is not a page migration; grapheme clusters
  such as combining-character sequences can still span chunks. Thanks to
  @sarankumar1325 (#331).
- **SDK viewer default bind.** An empty `host`, which asks the OS for its default
  wildcard bind, no longer causes otherwise accepted requests to return a 500.
  Request paths are parsed independently of the bind host; authority checks
  still run before route lookup or snapshot refresh.

### Contributors

Thank you to everyone who built this release:

- [@Yuren0312](https://github.com/Yuren0312) wrote the original fix for exact file
  identities on NTFS (#327).
- [@HeyImBG](https://github.com/HeyImBG) (Berat Gül) added wildcard viewer binds
  (#329), and fixed orphan markers on CRLF pages (#333) and numeric SRT captions
  (#337).
- [@BalderSKY](https://github.com/BalderSKY) made changed sources withdraw the
  concepts they dropped (#344).
- [@sarankumar1325](https://github.com/sarankumar1325) kept surrogate pairs
  whole when long chunks are cut (#331).
- [@ThomShark](https://github.com/ThomShark) added the Nodecode provider (#324).
- [@sachinkrgarg](https://github.com/sachinkrgarg) added the Atlara provider (#330).
- [@robpalumbowow](https://github.com/robpalumbowow) added the Hopscotch provider
  (#339).

Thank you also to [@JGKang92](https://github.com/JGKang92) (Jingyu Kang) for the
Windows reproduction (#325), [@fazralbs](https://github.com/fazralbs) for
reporting that web ingest could reach private addresses (#336),
[@ikatsura](https://github.com/ikatsura) for reporting that dropped concepts were
not orphaned (#342), and [@Erick0412-dev](https://github.com/Erick0412-dev) for
asking for wildcard viewer binds (#271).

## [1.6.0] - 2026-12-09

Plan for a wiki you expect to grow, publish its MCP server over HTTP, verify an
install without credentials, and use more providers and web sources. Existing
wikis need no migration; the expected-scale record, batch compile and portable
project commands are optional and local.

### Highlights

- **Expected scale on one machine.** `llmwiki init`, `llmwiki scale` and the
  `--expected-size` / `--expected-documents` flags record how large you expect a
  wiki to become and prepare a matching single-machine layout, with a paged
  `llmwiki catalog` for the largest one. A project with no record keeps its
  existing layout.
- **Serve MCP over HTTP.** `llmwiki serve --http <port>` publishes the MCP server
  at `127.0.0.1:<port>/mcp` for a proxy or tunnel, with an optional bearer token,
  and `--read-only` registers only tools that never write a project file.
- **A credential-free first run.** `llmwiki proof` builds a disposable sample
  wiki and proves a known fact and its source line range come back through the
  context-pack path agents use, with no API key and no model calls.
- **More providers and models.** New `runcrate` and `morse` providers, an
  AssetFeed embeddings example, and `LLMWIKI_ANTHROPIC_TOOL_CHOICE=auto` so
  Anthropic compiles work with models that reject forced tool selection, such as
  Claude Sonnet 5.5.
- **Better web and long-document ingest.** A URL that serves a PDF is now read as
  a PDF, web pages convert to cleaner Markdown, and
  `LLMWIKI_MAX_SOURCE_CHARS` raises the 100,000-character source limit.
- **Faster, lighter runs.** The CLI loads only the command being run, compile,
  lint and status reuse unchanged page reads, and locks and stores make fewer
  filesystem calls. Behavior is unchanged.
- **Usage receipts for subprocess hosts.** Opt-in, content-free JSON receipts
  for model and embedding calls, for hosts that run `llmwiki` as a child process.
- **Host-supplied models in the SDK.** `runCompilerOperation` runs compile and
  strict read-only query with completion and embedding callbacks you provide.

### Added

- **Expected scale on one machine.** `llmwiki init`, `llmwiki scale` and the
  `--expected-size` / `--expected-documents` flags of `quickstart` record how
  large you expect a wiki to become and prepare a matching on-disk layout.
  An expected scale is a planning target, not verified capacity: the profiles
  choose between single-machine layouts and provision nothing else.
- **A paged catalog for the largest local layout.** `llmwiki catalog` reports
  status, reconciles, verifies and pages listings one bounded page at a time,
  and offers backup, restore, pins and collection of the indexed stores.
- **Cancel a scale-down before it moves anything.** `llmwiki scale downgrade
  --cancel <plan> --readers-offline` (and `wiki.scale.downgrade.cancel`)
  returns an interrupted or refused scale-down that has not moved anything yet
  to the current indexed layout. It proves nothing moved first and otherwise
  refuses; it deletes nothing. A scale-down that had fenced the project keeps
  its planned smaller estimate on the record; one interrupted before fencing
  writes no record, so the estimate is unchanged. Once installation has begun,
  the only way forward is `--apply`.
- **Batch compile.** On a project whose segmented compile state is prepared,
  `llmwiki compile` runs as a bounded, resumable batch run, with
  `--batch-size`, `--restart` and a read-only `--report <runId>`.
- **SDK.** `initWiki`, `wiki.scale`, `wiki.catalog`, `wiki.compileReport` and
  the `batchSize` / `restart` compile options.
- **An experimental portable project path.** `llmwiki project` and the
  `portable_*` MCP tools work on a registered local directory. Its
  `originals` and `tiers` subcommands require hosted references; `federation`
  requires an explicit host, receiver and credentials file. Local SDK sessions
  refuse those capabilities. No remote portable backend ships in this package.
  Hosted clients send your token to the named host, and federation also sends
  the receiver your token for every shard you list; use `https://` unless the
  host runs on this machine. `portable-detached/2` is a contract only, with no
  detached-compile runtime. `llmwiki project resolve` rechecks a parked
  operation's target files before acting. If their exact bytes change between
  checks or before rollback writes, it refuses `targets_changed` without
  writing or closing the operation. `accept-external-bytes` is refused while a
  target file cannot be read: make it readable, then resolve again.
- **`llmwiki serve --http <port>`: the MCP server over streamable HTTP.** It
  listens on `127.0.0.1:<port>/mcp` for a proxy or tunnel to publish. With
  `--token-file`, every request must send that file's token as
  `Authorization: Bearer`, or it gets a 401. Without it the proxy owns
  authentication and the server admits only requests whose `Host` is
  `127.0.0.1:<port>` or `localhost:<port>`. In both modes a request with an
  `Origin` header other than the listener's own loopback origin is refused with
  403 (clients that send no `Origin` are admitted), and a POST must declare
  `application/json`. The transport is stateless, with no sessions. `--read-only`,
  for either transport, registers only the tools that never write a project file;
  `lint_wiki`, `query_wiki` and `run_eval` are not among them, because each can
  save a file. See [`docs/cli/serve.mdx`](docs/cli/serve.mdx).
- **`llmwiki proof`** builds a disposable sample wiki and proves, with no
  credentials and no model calls, that a known fact and its source line range
  come back through the context-pack path agents use. It refuses a directory that
  already has files, before writing, and exits non-zero when verification fails.
  `--dir <path>` and `--json` are available.
- **Generated wikilinks resolve in Obsidian.** Compile rewrites a link the model wrote by name, such as `[[Beta Topic]]`, to the page's filename with the same visible text, `[[beta-topic|Beta Topic]]`, for live pages, review candidates and batch compiles. Only a link whose slug equals the filename of a concept page offered to the model is rewritten; links that match no page, carry a `#heading` or `^block` fragment, end in `.md`, or sit in code stay as written, and pages already on disk are not touched. The same rewrite is available as the SDK function `canonicalizeWikilinks(markdown, pages)`, which resolves against an inventory you supply and returns the rewrites and diagnostics; see the SDK guide.
- **Providers.** `LLMWIKI_PROVIDER=runcrate` (`RUNCRATE_API_KEY`, default model
  `Qwen/Qwen3-235B-A22B-Instruct-2507`, which must support tool calls) and
  `LLMWIKI_PROVIDER=morse` (`MORSE_API_KEY`) route chat and tool calls through
  OpenAI-compatible endpoints. Neither serves embeddings to llmwiki: set
  `LLMWIKI_EMBEDDINGS=off` or route embeddings to another backend with
  `LLMWIKI_EMBEDDING_PROVIDER`. With embeddings on and no separate backend,
  compile refuses up front instead of failing every refresh. The providers page
  also gains an AssetFeed embeddings example.
- **`LLMWIKI_ANTHROPIC_TOOL_CHOICE`** (`any` by default, or `auto`) lets the
  Anthropic provider compile with models that reject forced tool selection, such
  as Claude Sonnet 5.5. Before, every structured call sent `tool_choice: any` and
  these models failed on the first extraction. With `auto`, a reply that does not
  call a requested tool is an error, not an empty result. The Converse provider
  shares the setting's validation.
- **`LLMWIKI_MAX_SOURCE_CHARS`** (default `100000`) sets how many characters of a
  source ingest keeps before truncating. The saved file still records
  `truncated: true` and `originalChars`, and the ingest warning now says how many
  characters were dropped. A value that is not an integer of at least 50
  is an error, not a silent fallback.
- **Usage receipts.** Set `LLMWIKI_USAGE_DIRECTORY` (an absolute, host-owned
  directory outside the project) and `LLMWIKI_USAGE_EXECUTION_ID` together to
  write one immutable, content-free JSON receipt per observed model or embedding
  response, without changing command output. Collection is off by default.
  Generation receipts cover OpenAI-compatible, Anthropic and Converse providers;
  embedding receipts cover OpenAI-compatible and Voyage calls. Agent-backed,
  offline and custom providers write none. Missing counters are null, never
  fabricated zeros, and this is observed-usage collection, not invoice
  reconciliation. See
  [environment variables](docs/configuration/environment-variables.mdx).
- **SDK: `runCompilerOperation`** lets hosts provide operation-scoped completion
  and embedding callbacks, with explicit model identities, for compile and strict
  read-only query. A compile works on a disposable copy and requires complete
  embedding coverage; a query works on an immutable copy, verifies the hashes of
  `wiki/index.md` and the embedding file first, and writes nothing. Review and
  the segmented `local-indexed` layout are outside this operation. See the
  [SDK guide](docs/guides/sdk.mdx).

### Changed

- **Web ingest routes by response type.** A URL that serves a PDF was decoded as
  text and handed to the HTML parser, which crashed or saved raw PDF syntax as a
  successful source. Each response is now classified by media type and a
  `%PDF-` signature before decoding, and PDFs go to the same extractor as local
  PDFs. Source frontmatter gains a `retrieval` block (`finalUrl`, `contentType`,
  `format`); `source` stays the URL you requested, and relative links resolve
  against the final URL after redirects. Headings, code blocks, tables and card
  links convert to Markdown more faithfully.
- **Ingest now refuses more bodies.** It refuses blank or scanned PDFs,
  non-text and non-PDF bodies, binary content served with a text type, and a page
  that is only a short login or sign-up prompt. Each used to be saved as a
  source. If a pipeline relied on that, expect an error for those URLs and ingest
  the file by another route.
- **The CLI loads only the command being run.** Each command loads its
  implementation on demand, `.env` is read only when present, and profile schema
  validation is compiled at build time. `--help` lists the same commands; the one
  text change is `workflow action`, now described as "Discover and run declared
  workflow actions".
- **Fewer filesystem calls, same behavior.** A process's start time is read once,
  and from the kernel on Linux (`/proc`) and, under Bun, on macOS, instead of
  spawning `ps`; Node on macOS still asks `ps`. Locks, preparations,
  stores and the event log do fewer reads, and compile, lint and status reuse a
  page's read within a run when the file is unchanged, rather than reading it
  again for each walk. Lock records keep the `startTime` field that
  `1.5.0` readers compare, so `1.5.0` and `1.6.0` processes can share a project.
- **Bun for contributors, Node for users.** The repository builds and tests on
  Bun with `bun.lock`; the vitest dependency and `package-lock.json` are gone.
  The published CLI and SDK still run on Node.js 24 or newer. Contributor docs
  describe Bun; user-facing docs still say npm and Node.
- **Provider SDKs and heavy modules load on first use**, so a command that does
  not call a model does not pay for them.
- **`scale status` reports what admission observes.** One record read now also
  reports `downgrading` while a scale-down needs same-plan recovery,
  `unreadable` when the record is missing beside indexed stores, and the new
  readiness `restoring` while an indexed-authority restore holds the project,
  each with a `reason`. Version 1 JSON and exit `3` are unchanged.
  `ScaleReadiness` gains `restoring`: code with an exhaustive switch or a closed
  decoder over the earlier values must accept it.
- **A lost or unreadable scale record is never replaced automatically.**
  `init`, `scale set`, `scale prepare`, `scale preview` and quickstart's estimate
  step refuse `scale_state_unreadable` while indexed stores remain; restore
  `.llmwiki/scale.json` by hand.
- **Ingest, SDK source delete and `schema init` take the project lock.** They
  used to write without it. One started while a compile (or `watch`) holds the
  lock now waits for the lock's bounded time and then refuses with a project-busy
  message. Nothing was written: retry once the other operation has finished.
- **`WikiCore` and `Wiki` gain three members.** The objects `createWikiCore` and
  `createWiki` return now also have `compileReport`, `scale` and `catalog`. Code
  that only receives these objects is unaffected. Code that builds a complete
  `WikiCore` or `Wiki` itself (a hand-written mock or stub) or implements either
  interface must add the three members to type-check.
- **Package metadata.** `@atomicstrata/llmwiki-core` no longer lists `commander`
  as a dependency, and adds a `./modules/*` export that the CLI's per-command
  loading uses. Code that imported `commander` only through core must depend on
  it directly.

### Fixed

- **`codex-agent` interrupts.** On interrupt, the provider's cleanup and the
  interrupt handler each removed the Codex working directory with their own
  recursive removal, racing each other. Both now await one shared removal.
- **Documentation.** The serve page lists the experimental portable project MCP
  tools (`llmwiki serve --project` registers only the eleven `portable_*` tools),
  and the AssetFeed example requires a nonblank `ASSETFEED_API_KEY` so llmwiki
  cannot fall back to `OPENAI_API_KEY`.

### Upgrade and compatibility

- **No migration.** A project with no expected-scale record keeps its existing
  layout, and `1.5.0` fixture tests cover unchanged original file bytes and read
  fields across the local layouts. They do not establish compatibility for every
  historical wiki: back up an important wiki and reopen it with your own CLI or
  SDK integration first.
- **Portable format 2 has no downgrade.** `llmwiki project` adoption of format 2
  is explicit, and portable-aware `1.5.0` binaries then refuse to modify that
  project.
- Review the lock, `ScaleReadiness`, `WikiCore` / `Wiki` and `commander` changes
  above if you embed the SDK, and the stricter web-ingest refusals if you script
  `llmwiki ingest <url>`.

### Limits

- A batch compile requires `--no-embeddings` and refuses `--review`,
  `--no-pages-limit`, a review policy that is not off, and pending review
  candidates. Unsupported options are refused before any credential check.
- `llmwiki compile` has no `--dry-run` and no `--rebuild-source` option.
- Compiling needs a model you configure, as before. No model is bundled.
- Scale-down cancellation's fenced path and durable interruption/recovery
  scenarios still await qualification.
- No performance or capacity figure is claimed for large corpora, and the
  speedups above are not a measured promise for your project.
- Portable recovery and `project resolve` assume cooperating writers: another
  program's change after rollback's own observation may be overwritten.
- The portable project path is experimental, and no remote portable backend
  ships in this package.
- Usage receipts record observed usage only: an HTTP error, an SDK retry or a
  killed process can incur spend without a receipt.

### Contributors

Thank you to everyone who built this release:

- [@xubenqiang](https://github.com/xubenqiang) (JohnnyXu) added
  `LLMWIKI_MAX_SOURCE_CHARS` (#290).
- [@LorenzoGentile](https://github.com/LorenzoGentile) built the opt-in usage
  receipts (#291).
- [@heydryft](https://github.com/heydryft) (Nirupam Bhowmick) added the Runcrate
  provider (#292).
- [@danruif](https://github.com/danruif) added the Morse provider (#312).
- [@nikolai-vysotskyi](https://github.com/nikolai-vysotskyi) added the AssetFeed
  embeddings example (#313).
- [@leonardocouy](https://github.com/leonardocouy) (Leonardo Flores) added
  `LLMWIKI_ANTHROPIC_TOOL_CHOICE` (#316).
- [@codingfeng-fufu](https://github.com/codingfeng-fufu) (Zonglin Feng) made the
  lock-owner liveness tests portable to Windows (#308).
- [@Octember](https://github.com/Octember) (Noah) moved the test suite to Bun
  (#298, #301, #302), cut filesystem calls and page reads (#299, #300), added
  `serve --http` and `--read-only` (#305), the per-file call-count baseline
  (#306) and the `codex-agent` interrupt fix (#297).

Maintainer work: the expected-scale, catalog, batch-compile and portable
project path, the credential-free `llmwiki proof` (#318), web ingest routing
(#315), Obsidian-resolvable generated wikilinks and `canonicalizeWikilinks` (#321), the portable MCP and AssetFeed documentation (#314), the host-supplied
`runCompilerOperation`, and the Memrank evidence-survival benchmarks (#319,
#320), which are repository scripts and are not part of the published package.

## [1.6.0-rc.1] - 2026-11-23

This prerelease is intended for the npm `next` dist-tag.

Expected-scale layouts are opt-in and local. With no expected-scale record,
a project keeps its existing storage layout; the lock behavior and SDK
interface changes under "Changed" below still apply.

### Added

- **Expected scale on one machine.** `llmwiki init`, `llmwiki scale` and the
  `--expected-size` / `--expected-documents` flags of `quickstart` record how
  large you expect a wiki to become and prepare a matching on-disk layout.
  An expected scale is a planning target, not verified capacity: the profiles
  choose between single-machine layouts and provision nothing else.
- **A paged catalog for the largest local layout.** `llmwiki catalog` reports
  status, reconciles, verifies and pages listings one bounded page at a time,
  and offers backup, restore, pins and collection of the indexed stores.
- **Cancel a scale-down before it moves anything.** `llmwiki scale downgrade
  --cancel <plan> --readers-offline` (and `wiki.scale.downgrade.cancel`)
  returns an interrupted or refused scale-down that has not moved anything yet
  to the current indexed layout. It proves nothing moved first and otherwise
  refuses; it deletes nothing. A scale-down that had fenced the project keeps
  its planned smaller estimate on the record; one interrupted before fencing
  writes no record, so the estimate is unchanged. Once installation has begun,
  the only way forward is `--apply`.
- **Batch compile.** On a project whose segmented compile state is prepared,
  `llmwiki compile` runs as a bounded, resumable batch run, with
  `--batch-size`, `--restart` and a read-only `--report <runId>`.
- **SDK.** `initWiki`, `wiki.scale`, `wiki.catalog`, `wiki.compileReport` and
  the `batchSize` / `restart` compile options.
- **An experimental portable project path.** `llmwiki project` and the
  `portable_*` MCP tools work on a registered local directory. Its
  `originals` and `tiers` subcommands require hosted references; `federation`
  requires an explicit host, receiver and credentials file. Local SDK sessions
  refuse those capabilities. No remote portable backend ships in this package.
  Hosted clients send your token to the named host, and federation also sends
  the receiver your token for every shard you list; use `https://` unless the
  host runs on this machine. `portable-detached/2` is a contract only, with no
  detached-compile runtime. `llmwiki project resolve` rechecks a parked
  operation's target files before acting. If their exact bytes change between
  checks or before rollback writes, it refuses `targets_changed` without
  writing or closing the operation. `accept-external-bytes` is refused while a
  target file cannot be read: make it readable, then resolve again.

### Changed

- **`scale status` reports what admission observes.** One record read now
  also reports `downgrading` while a scale-down needs same-plan recovery,
  `unreadable` when the record is missing beside indexed stores, and the new
  readiness `restoring` while an indexed-authority restore holds the project,
  each with a `reason`. The readable record and plan are kept; version 1 JSON
  and exit `3` are unchanged. `ScaleReadiness` gains `restoring`: code with an
  exhaustive switch or a closed decoder over the earlier values must accept
  it. `scale preview` uses the same read and, like `scale set`, refuses a
  pending scale-down before an unreadable record.
- **A lost or unreadable scale record is never replaced automatically.**
  `init`, `scale set`, `scale prepare`, `scale preview` and quickstart's
  estimate step refuse `scale_state_unreadable` while indexed stores remain;
  restore `.llmwiki/scale.json` by hand. `init` may create its ordinary
  directories before that check.
- **Ingest, SDK source delete and `schema init` take the project lock.** They
  used to write without it. One started while a compile (or `watch`) holds the
  lock now waits for the lock's bounded time and then refuses with a
  project-busy message. Nothing was written: retry once the other operation
  has finished.
- **Publishing from the source tree is refused.** A release is staged and
  verified first; see `CONTRIBUTING.md`, "Releasing".
- **`WikiCore` and `Wiki` gain three members.** The objects `createWikiCore`
  and `createWiki` return now also have `compileReport`, `scale` and
  `catalog`. Code that only receives these objects is unaffected. Code that
  builds a complete `WikiCore` or `Wiki` itself (a hand-written mock or stub)
  or implements either interface must add the three members to type-check.

### Limits

- A batch compile requires `--no-embeddings` and refuses `--review`,
  `--no-pages-limit`, a review policy that is not off, and pending review
  candidates. Unsupported options are refused before any credential check.
- `llmwiki compile` has no `--dry-run` and no `--rebuild-source` option.
- Compiling needs a model you configure, as before. No model is bundled.
- Scale-down cancellation's fenced path and durable interruption/recovery
  scenarios still await qualification.
- No performance or capacity figure is claimed for large corpora.
- Portable recovery and `project resolve` assume cooperating writers: another
  program's change after rollback's own observation may be overwritten.

## [1.5.0] - 2026-10-19

Separate what a wiki does from how it is stored on disk, connect to
bearer-authenticated Converse gateways, let compile extract only the pages a
source supports, and keep the viewer current without a restart. Existing wikis
upgrade in place with no migration. This stable release ships the same code as
`1.5.0-rc.1`; only the version and release documentation changed since the
candidate.

### Highlights

- **Wiki behavior is separated from local file I/O.** Compilation, retrieval,
  review, artifacts and project state now describe what they need through
  focused storage boundaries, and today's local-disk layout is their first
  implementation. Existing wikis keep working as they are.
- **Converse gateways as a provider.** `LLMWIKI_PROVIDER=converse` talks to a
  bearer-authenticated endpoint that speaks the Converse protocols.
- **`compile --no-pages-limit`.** Let a source yield as many or as few pages as
  it supports instead of asking for a fixed range.
- **A viewer that follows your compiles.** `llmwiki view` refreshes its snapshot
  without a restart, and its port can come from `LLMWIKI_VIEW_PORT`.

### Changed

- **Wiki behavior is separated from the filesystem operations that persist it.**
  Domain operations express what a feature needs, storage interfaces name the
  reads and writes those operations require, and local-disk implementations
  carry them out with the existing layout. Locking, atomic writes, path
  confinement, symlink handling and crash recovery stay in the local
  implementation, and each feature keeps deciding what a missing or corrupt
  record means. Your wiki keeps the same directory layout, file formats,
  defaults, and CLI, SDK and MCP entry points, with no migration or storage
  setting. Shared behavior is tested against both the disk implementation and
  non-disk test bindings, and existing wikis were compared across reads, writes,
  review and reopening by an earlier version. That supports a drop-in upgrade;
  it is not a guarantee of identical files, performance or platform behavior.
  This is groundwork for alternative storage and for testing wiki logic
  independently of the disk. It does not ship hosted storage, a remote backend,
  role-based permissions, or a public storage-plugin API. See
  [`ARCHITECTURE.md`](ARCHITECTURE.md#storage-separation).
- **Prompt version `v7`.** Every newly generated page records prompt version
  `v7`, including pages from default runs. Default prompt wording is unchanged.

### Added

- **Converse gateway provider.** `LLMWIKI_PROVIDER=converse` connects to a
  gateway exposing the Amazon Bedrock Converse and ConverseStream protocols with
  bearer authentication. Set the model, `LLMWIKI_CONVERSE_BASE_URL` and
  `LLMWIKI_CONVERSE_API_KEY` explicitly. Responses stream, structured extraction
  uses tool calls (`any` by default, `auto` via `LLMWIKI_CONVERSE_TOOL_CHOICE`),
  each request has a timeout, and failures report the HTTP status without
  echoing the service message or credentials. It does not discover AWS
  credentials, sign with SigV4 or serve embeddings; configure an embedding
  provider separately or set `LLMWIKI_EMBEDDINGS=off`. Its AWS protocol packages
  are optional peer dependencies, loaded only when Converse is selected.
  Contributed by @LorenzoGentile in #282.
- **`llmwiki view` picks up wiki changes without a restart.** The viewer
  rebuilds its snapshot in the background when a request arrives, at most once
  every five seconds. A request never waits for a rebuild, and a failed rebuild
  keeps the last good snapshot. Contributed by @Erick0412-dev in #275 (#272).
  Closing the viewer stops refreshing, waiting at most two seconds for a rebuild
  in progress, and a named pipe at `wiki/index.md` is treated as an unavailable
  index instead of a read that never returns.
- **`LLMWIKI_VIEW_PORT` sets the viewer's port** when `--port` is not given;
  `--port` still wins, and an invalid value fails at startup with an error
  naming the variable. Contributed by @Erick0412-dev in #274 (#271).
- **`--no-pages-limit` drops the requested concept count.** By default,
  extraction asks for 3–8 concepts per source. `llmwiki compile
  --no-pages-limit` (also on scoped `refresh`, and `noPagesLimit: true` in the
  SDK) removes that range and instructs the model to keep extraction to what the
  source supports. These are instructions, not an accuracy check, so generated
  pages still need review. A source may yield no pages, and that counts as
  success. The mode applies only to the run that passes the flag. Contributed by
  @LorenzoGentile in #277, merged as #285.

### Fixed

- **Wikilink markup in an extracted concept name no longer creates a duplicate
  page.** Names such as `[[Quality-Control|Quality Control]]` are reduced to
  their display text before the slug is derived, and a cached extraction that
  still contains markup is extracted again. Existing duplicate pages are not
  merged automatically. Contributed by @LorenzoGentile in #278.
- **GPT-6 Luna models work with the OpenAI provider.** Requests to `gpt-6-luna`
  and its hyphenated variants send `max_completion_tokens` and default
  `reasoning_effort` to `none`; an explicitly set effort still applies.
  Contributed by @LorenzoGentile in #279.
- **A named pipe in `sources/` no longer hangs freshness checks.** Source
  hashing opens files without blocking and accepts only regular files; the
  freshness check treats anything else as a missing source.
- **MCP wiki tools no longer write progress lines to stdout**, which is the
  JSON-RPC stream over stdio. Contributed by @vishalhabib99 in #270. The whole
  stdio server now runs in quiet mode, and a test reads the raw stream from the
  built CLI to check that every line is a JSON-RPC message.

### Contributors

Thank you to the contributors whose work shaped this release:

- [@LorenzoGentile](https://github.com/LorenzoGentile): Converse gateway provider
  ([#282](https://github.com/atomicstrata/llm-wiki-compiler/pull/282)),
  `--no-pages-limit` extraction
  ([#277](https://github.com/atomicstrata/llm-wiki-compiler/pull/277), merged as
  [#285](https://github.com/atomicstrata/llm-wiki-compiler/pull/285)), wikilink
  concept-title normalization
  ([#278](https://github.com/atomicstrata/llm-wiki-compiler/pull/278)) and GPT-6
  Luna request parameters
  ([#279](https://github.com/atomicstrata/llm-wiki-compiler/pull/279)).
- [@Erick0412-dev](https://github.com/Erick0412-dev): viewer snapshot refresh
  ([#275](https://github.com/atomicstrata/llm-wiki-compiler/pull/275)) and
  `LLMWIKI_VIEW_PORT`
  ([#274](https://github.com/atomicstrata/llm-wiki-compiler/pull/274)).
- [@vishalhabib99](https://github.com/vishalhabib99): quiet MCP wiki tools over
  stdio ([#270](https://github.com/atomicstrata/llm-wiki-compiler/pull/270)).

Credit includes original implementations completed or extended during maintainer review.

### Upgrade notes

- `1.5.0` is published to the npm `latest` dist-tag, so
  `npm install --global llm-wiki-compiler` installs it. The two supporting
  packages are pinned to the same version and install with it.
- Existing projects need no migration or configuration change for the storage
  separation. Back up a wiki you care about before upgrading, as you would for
  any release.
- The prompt version moves from `v6` to `v7`. Upgrading alone does not
  recompile unchanged sources, but a source that needs extraction again is
  extracted afresh rather than reusing a snapshot cached under `v6`.
- Converse is opt-in. Install `@aws-sdk/client-bedrock-runtime` and
  `@smithy/node-http-handler` only if you select `LLMWIKI_PROVIDER=converse`.
- The MCP Registry entry `io.github.atomicstrata/llmwiki` is published for
  `1.5.0` after the npm release, so MCP clients that install through the
  registry can resolve this version.
- If you tried `1.5.0-rc.1`, upgrade to `1.5.0` with no further changes.

## [1.5.0-rc.1] - 2026-10-15

**Release candidate.** This is a preview of `1.5.0`, published to the npm `next`
dist-tag for early testing. `1.4.2` remains the stable release on `latest`, and a
plain `npm install llm-wiki-compiler` continues to install it. Install the
candidate only by its exact version, and report problems before `1.5.0` is final.

Separate what a wiki does from how it is stored on disk, add a provider for
bearer-authenticated Converse gateways, give compile an extraction mode without a
fixed concept count, and fix several viewer, MCP and compile correctness issues.

### Highlights

- **Wiki behavior is separated from local file I/O.** Compilation, retrieval,
  review, artifacts and project state now describe what they need through
  focused storage boundaries, and today's local-disk layout is their first
  implementation. Existing wikis keep working as they are.
- **Converse gateways as a provider.** `LLMWIKI_PROVIDER=converse` talks to a
  bearer-authenticated endpoint that speaks the Converse protocols.
- **`compile --no-pages-limit`.** Let a source yield as many or as few pages as
  it supports instead of asking for a fixed range.
- **A viewer that follows your compiles.** `llmwiki view` refreshes its snapshot
  without a restart, and its port can come from `LLMWIKI_VIEW_PORT`.

### Changed

- **Wiki behavior is separated from the filesystem operations that persist it.**
  Until now, the code that decides what a wiki does (which sources changed, what a
  page links to, whether a review candidate can be approved) also opened, listed,
  locked and renamed files inline. That made the rules hard to test on their own
  and tied every feature to one physical layout. This release separates the two
  in three layers: domain operations express what a feature needs, storage
  interfaces name the reads and writes those operations require, and local-disk
  implementations carry out those reads and writes with the existing layout and
  mechanics. File handles, filesystem identity checks, locking, atomic writes,
  path confinement, symlink handling and crash recovery stay in the local
  implementation, rather than being promised by an abstraction that a different
  backend might not honor. Decisions about what a missing or corrupt record means,
  and which errors, warnings and review outcomes follow, stay with the feature
  that owns them.

  **What this means for you:** nothing to do. Your wiki keeps the same directory
  layout, file formats, defaults, and CLI, SDK and MCP entry points. There is no
  migration, registration step or storage setting to opt into. Shared behavior is
  exercised against both the disk implementation and non-disk test bindings, and
  existing wikis were compared across reads, writes, review, and reopening by an
  earlier version. That evidence supports a drop-in upgrade; it is not a guarantee
  that every file is byte-identical, that performance is unchanged, or that every
  platform behaves identically.

  This is groundwork for alternative storage and for testing wiki logic
  independently of the disk. It does not ship hosted storage, a remote backend,
  role-based permissions, or a public storage-plugin API.

### Added

- **Converse gateways as a provider.** `LLMWIKI_PROVIDER=converse` connects to a
  gateway exposing the Amazon Bedrock Converse and ConverseStream protocols with
  bearer authentication. Set the model, endpoint (`LLMWIKI_CONVERSE_BASE_URL`) and
  token (`LLMWIKI_CONVERSE_API_KEY`) explicitly; the provider streams responses,
  extracts structured results through tool calls (`any` by default, `auto` via
  `LLMWIKI_CONVERSE_TOOL_CHOICE`), bounds each request with a timeout, and reports
  failures by HTTP status without echoing the service message or credentials. It does not discover AWS credentials, sign with SigV4 or
  serve embeddings; configure an embedding provider separately or set
  `LLMWIKI_EMBEDDINGS=off`. The AWS protocol packages are optional peer
  dependencies, loaded only when Converse is selected, so other providers and
  defaults are unchanged. Contributed by @LorenzoGentile in #282.
- **`llmwiki view` picks up wiki changes without a restart.** The viewer now rebuilds its snapshot in the background when a request arrives, at most once every five seconds, so reloading the tab after a compile shows the new pages. A request never waits for a rebuild, and a failed rebuild keeps the last good snapshot. Contributed by @Erick0412-dev in #275 (#272). Closing the viewer also stops refreshing: a rebuild still running at that point is discarded, and shutdown waits at most two seconds for it. A named pipe at `wiki/index.md` is now treated as an unavailable index instead of a read that never returns.
- **`LLMWIKI_VIEW_PORT` sets the viewer's port.** `llmwiki view` reads its listening port from this variable when `--port` is not given; `--port` still wins, and an invalid value fails at startup with an error naming the variable. Contributed by @Erick0412-dev in #274 (#271).
- **`--no-pages-limit` drops the requested concept count.** By default, extraction asks for 3–8 concepts per source, which can push the model to turn passing mentions into pages of their own. `llmwiki compile --no-pages-limit` (also on scoped `refresh`, and `noPagesLimit: true` in the SDK) removes that range and instructs the model to keep extraction and pages to what the source supports. These are instructions rather than a check on accuracy, so generated pages still need review. A source may yield no pages at all, and that counts as success. The mode applies only to the run that passes the flag. Default prompts are unchanged, but the prompt version moves to `v7`, so extractions cached under the old version are not reused: a source that needs extraction again is extracted afresh. Contributed by @LorenzoGentile in #277, merged as #285.

### Fixed

- **Wikilink markup in an extracted concept name no longer creates a duplicate page.** A name returned as `[[Quality-Control|Quality Control]]` produced a different slug from `Quality Control`, so the same concept could get two pages with its sources split between them. Names are now reduced to their display text before the slug is derived, and a cached extraction that still contains markup is extracted again rather than reused. Existing duplicate pages are not merged automatically. Contributed by @LorenzoGentile in #278.
- **GPT-6 Luna models work with the OpenAI provider.** Requests to `gpt-6-luna` and its hyphenated variants failed because they sent `max_tokens`. They now send `max_completion_tokens` and default `reasoning_effort` to `none`; an explicitly set effort still applies. Contributed by @LorenzoGentile in #279.

- **A named pipe in `sources/` no longer hangs freshness checks.** If a compiled source was replaced by a named pipe or a directory, anything that checks page freshness, such as `llmwiki view`, would wait forever on the pipe or fail on the directory. Source hashing now opens files without blocking and accepts only regular files; the freshness check treats anything else as a missing source.
- **MCP wiki tools no longer write progress lines to stdout.** Over stdio, stdout is the JSON-RPC stream, and `ingest_source` printed its progress lines there, which a strict MCP client can treat as a broken stream. Contributed by @vishalhabib99 in #270: every wiki tool handler now runs quietly, as the OKF tools already did, and a test keeps their stdout clean. The stdio server as a whole now runs in quiet mode too, so resources, workflow tools and any future handler are covered, and a test reads the raw stream from the built CLI to check that every line is a JSON-RPC message.

### Contributors

Thank you to the contributors whose work shaped this candidate:

- [@LorenzoGentile](https://github.com/LorenzoGentile): Converse gateway provider
  ([#282](https://github.com/atomicstrata/llm-wiki-compiler/pull/282)),
  `--no-pages-limit` extraction
  ([#277](https://github.com/atomicstrata/llm-wiki-compiler/pull/277), merged as
  [#285](https://github.com/atomicstrata/llm-wiki-compiler/pull/285)), wikilink
  concept-title normalization
  ([#278](https://github.com/atomicstrata/llm-wiki-compiler/pull/278)) and GPT-6
  Luna request parameters
  ([#279](https://github.com/atomicstrata/llm-wiki-compiler/pull/279)).
- [@Erick0412-dev](https://github.com/Erick0412-dev): viewer snapshot refresh
  ([#275](https://github.com/atomicstrata/llm-wiki-compiler/pull/275)) and
  `LLMWIKI_VIEW_PORT`
  ([#274](https://github.com/atomicstrata/llm-wiki-compiler/pull/274)).
- [@vishalhabib99](https://github.com/vishalhabib99): quiet MCP wiki tools over
  stdio ([#270](https://github.com/atomicstrata/llm-wiki-compiler/pull/270)).

Credit includes original implementations completed or extended during maintainer review.

### Upgrade notes

- This is a release candidate on the `next` dist-tag; `1.4.2` stays on `latest`.
  Install it by exact version: `npm install --global llm-wiki-compiler@1.5.0-rc.1`.
  The two supporting packages are pinned to the same version and install with it.
- Existing projects need no migration or configuration change for the storage
  separation. Back up a wiki you care about before trying any preview release,
  as you would for any upgrade.
- The prompt version moves from `v6` to `v7`, and every newly generated page
  records `v7`, including pages from default runs without `--no-pages-limit`.
  Upgrading alone does not recompile unchanged sources, but a source that needs
  extraction again is extracted afresh rather than reusing a snapshot cached
  under `v6`.
- Converse is opt-in. Its protocol packages are optional peer dependencies;
  install them only if you select `LLMWIKI_PROVIDER=converse`.
- The MCP Registry entry `io.github.atomicstrata/llmwiki` is not updated for
  this candidate. MCP clients that install through the registry keep a stable
  release; to try the candidate over MCP, point your client at an installed
  `llmwiki serve` from `1.5.0-rc.1`.

## [1.4.2] - 2026-10-02

### Fixed

- **`codex-agent` compiles again.** Concept extraction failed with `invalid_json_schema` (#266), because Codex accepts only strict output schemas: every object closed with `additionalProperties: false`, and every property required. The provider now sends Codex a strict copy of each tool schema. Optional fields become nullable, and a `null` answer is dropped before the reply is checked against the original schema, so optional fields keep their meaning. Thanks to @frankstallone for the report and the diagnosis.

## [1.4.1] - 2026-10-01

### Agent discovery

- Make llmwiki easier to find through searchable npm metadata and a versioned
  MCP Registry manifest.
- Bundle an Agent Skill that guides agents to inspect the wiki and retrieve
  cited context before generating answers or updating knowledge.
- Improve MCP tool descriptions and setup documentation. Existing tool names,
  inputs, and execution behavior are unchanged.

### Documentation

- Highlight the main 1.4.0 benefits at the top of the README and place the
  Configurable Lifecycle Profiles introduction in release order.
- Consolidate the 1.4.0 changelog, retain contributor credits, and refresh the
  architecture guide against the released implementation.
- Republish the matching package set so npm displays the updated README.

## [1.4.0] - 2026-10-01

Review answers before publishing, reduce repeated compilation work, and trace
answers back to the pages that informed them. Continue installing
`llm-wiki-compiler`; its supporting packages use matching versions.

### Highlights

- Review generated answers and approve candidate batches before publication.
- Reuse source extraction and prompt prefixes, with grounded query reporting
  and embedding fallback enabled by default.
- Isolate Claude generation from personal/project coding instructions; existing
  Claude login remains usable. Clarify target-first wiki-link aliases.
- Ship the optional read-only source-review cockpit and split SDK packages.

### Contributors

- [@LorenzoGentile](https://github.com/LorenzoGentile): batch review approval
  ([#231](https://github.com/atomicstrata/llm-wiki-compiler/pull/231)) and embedding
  refresh opt-out ([#206](https://github.com/atomicstrata/llm-wiki-compiler/pull/206)).
- [@chenleji](https://github.com/chenleji): non-ASCII MCP resource reads
  ([#230](https://github.com/atomicstrata/llm-wiki-compiler/pull/230), completed in
  [#246](https://github.com/atomicstrata/llm-wiki-compiler/pull/246)) and indexed
  wikilink/freshness lookups
  ([#229](https://github.com/atomicstrata/llm-wiki-compiler/pull/229), completed in
  [#247](https://github.com/atomicstrata/llm-wiki-compiler/pull/247)).

Credit includes original implementations completed or extended during maintainer review.

### Upgrade notes

- Experimental artifact/workflow types can require consumer changes; read the
  [SDK upgrade notes](docs/guides/sdk-upgrade.mdx).
- Newly generated concept pages record prompt version `v6`. Upgrading alone
  does not regenerate unchanged sources. Review source-triggered updates with
  `compile --review` before approval.
- Query answers use wiki-page citations. The existing source-line citation
  lint rule can warn about these answers even when their page links resolve.
- Embedding failures return warnings by default; use `embeddingFailure: "throw"`
  for strict failures. Recovery may requeue older quarantined work; consult the
  embedding configuration guide before upgrading a large wiki.
- The source-review cockpit is off by default, read-only, and loopback-only.
  Native Windows remains outside the live acceptance coverage.

### Added

- Experimental source-review cockpit, explicitly enabled with SDK
  `startViewer({ sourceChanges: true })` on loopback. Compare current source
  excerpts, saved concept pages, and pending proposals; inspect metadata changes
  and copy a shell-quoted terminal command for the selected candidate file.
  This is read-only and off by default; it does not generate or approve changes.
- Nested source-state bindings now survive candidate sanitization, so approving
  a reviewed update retains normalized nested source hashes rather than
  silently dropping them. Pending proposals can cover unchanged nested sources;
  batches with conflicting revisions of one nested source now refuse before
  writing. Unsafe paths remain rejected.

- **Batch review approval.** `llmwiki review approve-batch --input <manifest.json>` approves a set of review candidates with one finalization instead of one per candidate. Contributed by @LorenzoGentile in #231: single and batch approval now share one finalizer that keeps single approval's preconditions, recovery gate and citation policy; the batch records its embedding work in `.llmwiki/review-embedding-intent.json` before promoting any page, so an interrupted batch recovers its own work without touching unrelated retries; and a store that needs migration defers instead of spending retries. See the `review` command docs for the full contract.

- Validated answer publication: `query --save --review` and SDK `review: true`
  stage separate validated-answer review candidates with IDs, canonical answer
  documents, body-only audit digests and a closed precondition on the target
  page. Approval rechecks current citations, the body digest and the target
  precondition under the lock, preserves exact validated bytes, warns before
  replacing an unchanged existing query, and removes only the approved
  candidate. Pending targets must be published first; edited answer bodies
  require regeneration and restaging.

- Split-package distribution: `@atomicstrata/llmwiki-core` is engine-free;
  `@atomicstrata/llmwiki-local-workflows` takes an explicit core host; the standard
  `llm-wiki-compiler` package composes both at matching versions and retains
  existing CLI/SDK entry points. Duplicate-core composition now fails before
  I/O, including standard facade initialization. See the
  [SDK upgrade notes](docs/guides/sdk-upgrade.mdx) for experimental source changes.
  Registry publication requires dependency-first release of all three packages;
  the release workflow now publishes core, engine and facade in that order from
  one commit.

- Generic domain SDK record
  preparation/observation/retirement, operation-bundle authority and recovery,
  preparation lifecycle, configurable operation packs and capability providers.
  The SDK does not expose operator apply. Standalone product-process packages
  remain separate; public builtin ontology templates are preserved.
- Live workflow projection, retained stage outputs and PDF delivery integrated
  with the public viewer, restricted to loopback. Legacy experiment projection
  inputs remain compatible; new providers use generic fact panels.
- Migration safeguards: exact selected-candidate custody, operation-aware lint
  proposal locking, confined reset deletion, and refusal of
  legacy compaction when it would discard operation-bound relation history.
  Ordinary compilation retains tolerant discovery of unrelated malformed records;
  strict whole-store checks belong to the new authority interfaces.

- Local integration upgrade notes: workflow starts synchronously capture the
  durable JSON form of inputs before asynchronous work. Returned inputs now match
  reopened inputs (for example, dates become strings); sparse arrays and function
  fields follow JSON normalization. Hidden fields remain omitted, JSON hooks are
  supported, and depth/size/non-finite-number guards remain. Typed action inputs
  retain their schema validation rather than coercing objects into scalar fields.
  New authority interfaces continue to require strict data-only input capture.
- Experimental SDK types add member-bearing artifact inputs and new workflow
  statuses/events, including terminal refusal. Consumers with exhaustive switches
  or interfaces extending `SdkWriteArtifactInput` may need source updates: artifact
  input is now a body-or-members union. Existing single-body calls remain supported.
- Approved safety changes recover pending journals before further mutation, refuse
  archive overwrite and selected filename/record-ID disagreement, and reject
  detected drift in confined reads/writes. A confined write error after rename
  does not prove nothing was written; reconcile its outcome before retrying.

- Advisory pre-approval citation reports with `eval --candidates`. Fast mode
  inventories current evidence; full mode reuses the citation judge on a bounded
  sample. Reports identify exact draft revisions and unavailable/changed evidence
  without approving drafts or changing live evaluation history.

- Persistent lint and status warnings for quarantined embedding refreshes,
  including exhausted entries held in pending and unreadable quarantine markers.

- **Embedding refresh opt-out** — `LLMWIKI_EMBEDDINGS=off`, `false`, `0`, or
  `no` skips all embedding refreshes, including `query --save`, without reading
  or writing the embedding store or durable pending queue. Compile still
  validates its chat provider but does not require an embedding backend. This
  lets deployments with their own semantic index keep compile and review
  workflows while avoiding an embedding store they never consume.

  Existing embedding and pending files remain untouched while refreshes are
  disabled. After re-enabling them, the next non-review compile reconciles
  missing and stale vectors even when no sources changed.
  Enabled non-review compiles also reconcile unchanged wikis, with bounded
  retries and potential full re-embedding after backend changes. See the
  [compile guide](https://llmwiki.atomicstrata.ai/cli/compile#embedding-reconciliation)
  and [embedding configuration](https://llmwiki.atomicstrata.ai/configuration/environment-variables#embeddings)
  for costs, strict-mode failures, and quarantine recovery.

### Changed

- Indexed wikilink and freshness lookups avoid scanning every page for each link,
  improving context generation on larger wikis. Contributed by @chenleji in
  [#229](https://github.com/atomicstrata/llm-wiki-compiler/pull/229), completed in
  [#247](https://github.com/atomicstrata/llm-wiki-compiler/pull/247).

- **Queries report only the pages the model saw, and fall back when embedding fails.** These were opt-in before and are now the default for `llmwiki query`, the SDK `query` and `search`, and the MCP `query_wiki` and `search_pages` tools.
  - `pageIds`, `refs`, `selectedPages` and the activity log name only pages whose content reached the answer model. A selected page that can't be read is left out and reported in a `page-hydration-dropped` warning. Excerpts from pages outside that set are no longer sent to the model.
  - When the embedding call fails, for example with a provider that cannot embed, pages are selected without embeddings and an `embedding-degraded` warning is returned instead of an error. Pass `embeddingFailure: "throw"` for the old strict behavior.
  - `llmwiki query` now prints the result's warnings after the answer.
  - `grounding: "hydrated"` is still accepted but no longer changes anything.

- **Embedding retry limits are now bound to page content.**
  - Pages changed while embeddings were off are refreshed again. A page that hit the retry limit used to stay excluded if it changed while embeddings were disabled, or outside llmwiki. Each retry entry now records the content it failed on, and the next compile with embeddings enabled retries any page whose content has changed since. With embeddings disabled, no command touches the retry files at all; this restores the earlier guarantee, including for `review reject`.
  - Retry limits hold for unchanged content. Re-saving identical content, or naming the page explicitly, no longer resets its budget. After fixing a provider, reset the page's retry entries instead; the environment-variables docs describe how.
  - Only real failures count. A failed provider request charges only the pages in that request. Pages that were never sent, or were sent but blocked by another page's failure, are not charged. A failure before any request charges nobody. If requests succeed but the results can't be saved, the pages sent are charged, so paid work that can never be saved stops.
  - Quarantine entries from earlier versions are re-queued once by the next enabled compile, with up to five additional retry rounds each. The compile announces this, and `llmwiki status` reports it.
  - The retry files' size limit rises from 256 KiB to 512 KiB, so 5,000 typical entries still fit with their content hashes.

- **Review approval keeps reusable extraction for unchanged co-owners.** Approving a shared-page candidate rewrote every contributing source's state and dropped its saved extraction, so each co-owner was re-extracted on the next compile that touched the shared page. A source whose bytes and concepts the approval leaves unchanged now keeps its snapshot; reuse still re-validates it.

- **Faster CLI start-up.** Web ingestion now loads jsdom, Readability and Turndown only when a URL is ingested, instead of on every command. Measured on a local build: `llmwiki --version` 340 ms to 228 ms and `llmwiki status` 707 ms to 601 ms (medians of 10 runs).

- **Concept-page prompts list the pages a page may link to.** Pages are generated in parallel and written together at the end, so a page never saw the titles of the pages written alongside it and guessed link targets that then failed to resolve. Every concept-page prompt in a compile now lists this compile's concepts and the existing pages (the same list for every page, one entry per page, rendered lines capped at 8,000 characters), and asks the model to link only to those. A page whose file name differs from its title is offered as an explicit `[[slug|Title]]` link so the entry always resolves. Titles are treated as data: each is reduced to one plain line, and titles containing link syntax are left out. In a live docs compile (two runs each), broken wikilinks fell from 196 and 199 to 13 and 24; most of the remainder are `[[wikilinks]]` syntax examples copied from the source docs. Page prompts are about 22% longer, estimated cost rose about 6%, and the share of cited paragraphs fell about 2.5 points (mostly one-line list lead-ins).

- **Query page selection sends the wiki index before the question.** Without embeddings, every query on a wiki selects pages over the same index, which previously came after the question, so no two queries shared a prompt prefix. With the index first, backends that reuse a common prefix can skip it on later queries; the prompt size is unchanged. Replaying 5 queries on an 11-document docs wiki offline, the shared-prefix share of selection prompts rose from 0.4% to 80% (the most possible, since the first query has nothing earlier to share).

- **Page prompts put shared content first.** The page-generation prompt now orders its parts from most to least shared: fixed instructions, then the source material (now closed by an end marker), then the existing page, related pages and the concept name. Pages drawn from the same sources now share an identical prompt prefix, which backends that reuse a common prefix can skip re-reading; for backends that do not, the prompt stays essentially the same size. Replaying an 11-document docs corpus offline, the share of page-prompt text that is a prefix already sent in an earlier page prompt rose from 0.5% to 88%. Extraction snapshots with an incompatible prompt version are refreshed when their sources next participate in compilation.

- Incremental compile reuses committed extraction metadata for unchanged shared
  contributors and regenerates only affected concepts, reducing repeated model
  calls as the wiki grows. Unchanged contributors retain their ownership and
  supply evidence without regenerating unrelated pages; deletion/retry reconciliation and reviewed
  compiles remain fresh. Optional snapshots live in `.llmwiki/state.json` and
  fall back to extraction when missing or incompatible. See
  [incremental compilation](docs/cli/compile.mdx).

- Query saving now validates citations freshly under the project lock. Direct
  saves refuse pending or broken links; reviewed staging allows pending links.
  Unavailable validation refuses both while preserving the generated answer.
  CLI citation refusals exit nonzero; the direct-save profile refusal retains
  its warning and exit-zero behavior. Reviewed staging is allowed in
  profile-enabled projects and its approval routes through the planner. SDK and
  existing MCP save results expose `publicationRefusal` instead of a saved
  slug; MCP adds no review option. An unavailable advisory report can still be
  followed by a successful fresh save check. No recognized links is accepted,
  not proof of factual support. `--review` without `--save` is rejected before
  any provider request.
- Generic default concept/query approval refuses genuinely broken links while
  retaining pending-chain and existing unique-retained-prefix repair behavior.
  An unavailable generic check warns and continues existing approval policy;
  typed candidates keep their typed policy.
- Validated-answer candidates carry a target precondition: approving one after
  the target page changed or appeared refuses with a restaging instruction and
  retains the candidate. Rejection archives a queue file by its explicit id
  without promotion admission, so malformed metadata can still be cleared.

### Fixed

- Isolate Claude generation and extraction from personal/project instructions and
  filesystem settings, preventing coding-session status markers from entering
  wiki pages and answers while retaining existing login access.
- Clarify target-first wiki-link aliases in page-generation prompts; approval
  continues to refuse links to missing targets.
- MCP resources now read non-ASCII page slugs, including Chinese titles, while
  keeping reads confined to the wiki directory. Contributed by @chenleji in
  [#230](https://github.com/atomicstrata/llm-wiki-compiler/pull/230), completed in
  [#246](https://github.com/atomicstrata/llm-wiki-compiler/pull/246).

- **Viewer tests no longer fail each other at random.** The viewer test harness's own tests wrote throwaway modules into `src/viewer/assets/`, and any viewer test mounting at the same moment loaded them and failed. They now pass those modules to the harness in memory, and a test checks that the shared directory is never touched.

- **Links written inside code are no longer treated as links.** A `[[...]]` inside fenced, indented or inline code is text, and link repair and publication already skipped it. Lint, `lint --fix` plans, the link graph (backlinks, orphans and the viewer graph), schema link counts, the `rm` plan and OKF export/import now agree. Lint no longer reports code examples as broken wikilinks: on two live docs wikis, 12 of 13 and 13 of 24 reported broken links were inside code. OKF export no longer rewrites a wikilink in inline code, and OKF import no longer turns a link inside code into a wikilink.

- **Every wikilink reader now finds exactly the links the viewer renders.** Readers used to treat some `[[...]]` text as links that the viewer and answer citations do not: an escaped `\[[...]]`, a wikilink inside a Markdown link's text or URL, an autolink, a reference definition, and `[[...]]` written as a link's text as in `[[text]](url)`. A link containing a lone `]`, such as `[[a]b]]`, was missed. Lint, `lint --fix` plans, the link graph, schema link counts, the `rm` plan, link repair and OKF export now take links from the viewer's own parser, so they agree on every page. Link repair and OKF export no longer rewrite text inside a URL, a link's text or an escaped bracket.

- **A FIFO in the project can no longer hang llmwiki.** The hardened readers for `.llmwiki` files and graph stores (the embedding retry markers, `state.json`, the lock owner, the embedding index, journals, the profile, and the relation and event stores) opened files without following symlinks, but a named pipe placed at one of those paths still blocked the open indefinitely, often while the project lock was held. These opens are now non-blocking, and anything other than a regular file is refused, with the same result as any other unreadable file. The same fix covers the workflow custody copy and provider package leaves.

- **Batch approval refuses up front when the embedding retry queue is full.** A full or unreadable retry queue was only discovered at finalization, after the batch's pages were already live. The batch now checks, before promoting anything, that the queue can record its known pages using the same caps as the refresh, and refuses with every candidate still pending if not. Link rewrites discovered during finalization are still checked there and recovered on retry. With embeddings disabled there is nothing to queue and the check is skipped.

- **Rejecting a candidate from an interrupted batch no longer strands its embedding work.** `review reject` now hands the embedding work that candidate recorded to the embedding retry queue before archiving it, so the next `compile` refreshes those pages, including rewritten pages that were quarantined for their earlier content. Batch-mates still pending keep their recovery. It confirms the work was recorded before releasing the intent. With embeddings disabled it touches no retry file; the next enabled compile recovers any page whose content changed. The work is keyed from the exact bytes being archived, so a record that no longer passes admission still releases it. If the queue is full or the storage is unreadable, the rejection refuses and the candidate stays pending. Corrupt intent JSON now reports the same invalid-intent error as other malformed intent.

- **Wikilink resolution no longer rewrites code.** The rule-based resolver linked every mention of a page title, including inside code, so commands and paths such as `.llmwiki/state.json` were corrupted into `.[[llmwiki|llmwiki]]/state.json`. It now skips literal Markdown, using the parser-backed check link repair uses plus raw HTML blocks: fenced code (including indented, nested and blockquoted fences), indented code blocks, HTML blocks such as `<pre>` and `<script>`, and inline code spans, including spans that wrap a line. Link repair itself is unchanged. Prose mentions are linked as before. On an 88-page docs wiki, links inside code fell from 168 to 13 (the remainder were written by the model, not the resolver).

- **Wikilink resolution no longer breaks Markdown links, reference definitions or tables.** The resolver also linked title mentions where a link cannot go. `[the docs](https://example.com/llmwiki)` became `[the docs](https://example.com/[[llmwiki|llmwiki]])`, breaking the URL. Mentions in link text, image alt text, autolinks and reference definitions were rewritten too. A mention in a table cell was replaced by a link whose `|` split the cell. Unused reference definitions were rewritten as well. The resolver now links a mention only if the viewer's own parser reads the new text as a link at that place and the page otherwise renders exactly as it did. Prose mentions are linked as before.

- Embedding reconciliation now attempts only work with a persisted retry budget.
  Full retry markers defer new work without discarding prior failed-attempt counts;
  full quarantine markers retain exhausted entries in pending without retrying them.
  Deferred work warns (or fails after settlement in strict mode). Eligible pages
  deferred by capacity or quarantine retain their same-backend v3 cached vectors
  without relabeling stale content as current.

## [1.3.0] - 2026-09-11

### Highlights

- **A fresh look for your wiki.** Scientific Clay brings soft surfaces and rounded typography; Minimal follows the system light/dark setting. Switch instantly between these and Nebula Light or Dark without reloading your page (#222).
- Recursive source folders, literal path exclusions, and explicit project-specific compile instructions let the wiki follow your project structure (#215, #209).
- Bounded binary embedding storage supports larger indexes without the previous JSON serialization limit. Retrieval still loads the index into memory; this is not an unlimited-scale or out-of-core search engine (#216).

### Contributors

Credit includes original implementations, feature requests, and diagnoses, including work completed or extended by maintainers:

- @carmilso: project-level compile-instructions request (#144), delivered in #209.
- @jstammers: long-source limitation report and completion-budget request (#203), delivered in #210.
- @LorenzoGentile: thinking-mode diagnosis and gateway extension proposal (#185), delivered in #211, and the earlier language/reasoning work extended in #212.
- @Marc-oss-hub: original OrcaRouter provider contribution (#182), extended with embedding routing in #212.
- @squ1ddy: canonical-folder workflow and recursive source discovery request (#164), delivered in #215.
- @bdogabriel: large-corpus report and reference implementation (#99, #98), completed in #216.

### Upgrade notes and limits

- Scientific Clay is the new default for browsers without a saved theme. Existing saved `light` and `dark` preferences migrate to Nebula Light and Nebula Dark respectively. Minimal follows the system setting; all four themes remain selectable (#222).
- Binary embedding storage removes the large-JSON serialization bottleneck, not memory requirements. Existing JSON remains a historical backup after migration, not a recovery fallback.
- Native Windows validation and CI remain outstanding (#217). Live gateway thinking-mode verification (#219) and authenticated OrcaRouter embedding batch verification (#220) remain follow-ups, not claims of this release.

### Changed

- Symlinked entries under `sources/` are no longer compiled in any mode,
  including the default flat mode. The next ordinary compile retires their
  previously compiled contributions: exclusive pages become orphaned and shared
  pages are rebuilt from remaining sources. The symlink and its target are left
  untouched. Replace source symlinks with regular files to retain those inputs
  before compiling after upgrading (#164).

### Fixed

- Shared reconciliation-test setup is deduplicated instead of suppressed, so
  full-repository health checks pass without changing tooling or thresholds.

- Ingest activity-journal source references now use forward slashes on Windows.
  Test fixtures also isolate operator paths and handle native paths, ESM imports,
  npm launchers and POSIX-only checks explicitly. Native Windows CI remains a
  separate outstanding gate (#175). Without readable process start times,
  project locks retain their existing conservative PID-only fallback.
- Private-file readers and append-only stores no longer silently drop missing
  native no-follow flags: a portable identity check protects the leaf, and
  missing stores use exclusive creation. Directory anchoring refuses unsupported
  platforms. Native Windows validation and CI remain outstanding (#175).

- Rule extraction now reprocesses unchanged sources when `LLMWIKI_OUTPUT_LANG`
  changes or is cleared, tracking successful progress per source so a partial
  failure remains retryable (#186).

### Added

- Scientific Clay and Minimal viewer themes, a labeled four-theme selector, saved-preference migration, and bundled local fonts with their licenses (#222).

- Single-file binary embedding storage for large wikis, with automatic selection
  above the JSON limit and optional `LLMWIKI_BINARY_EMBEDDINGS`. Later writes
  stay binary; existing JSON is preserved as a historical backup, not a fallback.
  Thanks to @bdogabriel for the large-corpus report and reference implementation
  (#99, #98).

- Opt-in recursive `sources/` discovery and literal path exclusions in project
  config, preserving nested relative IDs across compilation and source browsing.
  Deselection retires compiled contributions without deleting source files.
  Thanks to @squ1ddy for the canonical-folder workflow and request (#164).

- A public test type-check command and pull-request CI job with a per-file,
  downward-only baseline for the existing diagnostic backlog (#200).

- OrcaRouter embeddings with namespaced model selection, gateway-specific
  credentials, and independent `LLMWIKI_EMBEDDING_PROVIDER=orcarouter` routing
  (#186), building on @Marc-oss-hub's provider contribution.

- `LLMWIKI_OPENAI_EXTRA_BODY` adds explicit gateway-specific chat fields while
  preserving compiler-owned request fields and required tool calls. Thanks to
  @LorenzoGentile for the thinking-mode diagnosis and proposal (#185).

- `LLMWIKI_MAX_TOKENS` configures the shared completion budget while retaining
  the 4096 default; internal calls with a fixed limit are unaffected. Thanks to @jstammers for
  reporting the long-source limitation and requesting the setting (#203).

- `llmwiki compile --instructions <path>` reads explicit project guidance and
  adds it to the existing compile policy. The UTF-8 file is limited to 64 KiB;
  changing or omitting it regenerates affected pages, including review
  candidates. No files are discovered automatically, and provenance stores
  only the policy digest. Thanks to @carmilso for the request (#144).

## [1.2.0] - 2026-09-09

### Highlights

- Profile-aware viewer navigation, declared record fields, relationships, provenance and evidence drill-down. Stored source previews are distinguished from original-publication links; artifact bytes are freshly verified and served only on loopback. Narrow layouts, plain-language labels and initially fitted, yielding graph layouts improve browsing.
- OrcaRouter provider support with `openai/gpt-4o-mini` as its default and explicit credentials; embeddings remain unwired and fail closed.
- Typed pages use the profile's declared title field. Citation line-list parsing is shared across consumers and accepts whitespace around commas.
- Invalid concurrency warnings use stderr, preserving the quickstart JSON output channel.

### Contributors

Credit includes original proposals, reports and diagnoses, including work completed or extended by maintainers:

- @PipDscvr: profile-aware viewer and declared fields (#176, #177, #180, #189), Windows path fixes (#172), separate embedding providers (#174), and source removal (#179).
- @LorenzoGentile: optional Sources sections (#183), reasoning-model request compatibility (#184), and abbreviated-wikilink repair (#193).
- @Marc-oss-hub: OrcaRouter provider support (#182).
- @typevolant: citation line-list parsing and validation (#166), including the groundwork for #168.
- @TigerOfCountryYao: original embedding opt-out, additive system policy, and shared-page reconciliation contributions (#169, #170, #171), completed in #198, #195 and #199.
- @binyangzhu000-sudo: original Atlas Cloud provider contribution (#167), completed in #190.
- @suyunzzz: subscription-authentication request (#56), addressed through local CLI-session reuse in #205.
- @tienlx91: source-removal request (#60), implemented in #179.
- @carmilso: project-level compile-instructions request (#144), partly addressed by the SDK system policy in #195.
- @knew-inventai: separate embedding-endpoint request (#154), implemented in #174.
- @squ1ddy: Windows profile-path report and diagnosis (#163), addressed in #172.
- @graysoncooper: quickstart JSON-output corruption report (#191), addressed in #204.
- @ddiall: ingestion-quality feedback in the source-removal discussion (#60).

### Known limitations

- Windows path fixes are included, but release CI remains Linux-only. Full Windows filesystem-confinement guarantees are not verified; use Linux for untrusted projects until #175 is resolved.

### Added

- **OpenAI Codex CLI provider** — `LLMWIKI_PROVIDER=codex-agent` or
  `--provider codex-agent` delegates chat and structured generation to a locally
  authenticated Codex CLI. The same one-run `--provider` override is now
  available on `compile`, `refresh`, `query`, `watch`, `rules extract`, `eval`,
  and `quickstart`. Codex runs non-interactively in an ephemeral read-only
  sandbox with a minimal environment, bounded output and process-tree lifetime,
  interruption cleanup, and independently validated structured results. It
  never reads project `.env` files or falls back to API-key authentication when
  explicitly selected; embeddings require an explicit existing backend.

- **Skip embeddings on compile** — `compile({ embeddings: false })` runs page generation, links and the lexical index without any embedding-provider call or pending-embedding retry, for an SDK host that maintains its own semantic index. Omitting it is unchanged.

  The flag closes a gap that is provider-specific. With `anthropic` or `claude-agent` a caller can already opt out by not setting `VOYAGE_API_KEY`, but the `openai` embedding credential falls back to `OPENAI_API_KEY` and `ollama` needs no key at all, so those callers had no way to compile without embedding except to break chat.

  Contributed by **@TigerOfCountryYao** (#169).

- **Caller system policy on compile** — `compile({ systemPolicy })` appends deployment-specific editorial or publication guidance to the built-in compile prompts, for SDK hosts that need it without forking the prompts. It is additive rather than a replacement, sits before the source material, and blank or omitted leaves the prompt byte-identical.

  It is advisory rather than enforceable: a policy makes a model more likely to follow a rule, and nothing downstream verifies that it did. Anything that must hold belongs in a lint rule or a trust gate.

  The policy is a prompt modifier, so changing or clearing it regenerates the pages compiled under the previous one, and replaces a pending review candidate produced under it. Each page records the policy's **digest**, never its text, since the modifier set travels into `state.json`, page frontmatter and the JSON export. `PROMPT_VERSION` advances to `v2`.

  Groundwork by **@TigerOfCountryYao** (#170), and see #144 for the request this partly answers.

- **Atlas Cloud provider** — `LLMWIKI_PROVIDER=atlascloud` (aliases `atlas-cloud`, `atlas`) routes chat and tool calls through the [Atlas Cloud](https://www.atlascloud.ai) gateway, which exposes an OpenAI-compatible API across models from several publishers. Authenticate with `ATLASCLOUD_API_KEY` or `ATLAS_CLOUD_API_KEY`; `ATLASCLOUD_BASE_URL` overrides the endpoint.

  Model ids are namespaced by publisher, and `compile` extracts concepts through a tool call, so the default is a model Atlas Cloud lists as supporting tools. Embeddings are not wired up: the provider fails closed rather than inheriting OpenAI's semantics, so route them elsewhere with `LLMWIKI_EMBEDDING_PROVIDER` for semantic search.

  Contributed by **@binyangzhu000-sudo** (#167).

- **Separate embedding provider** — `LLMWIKI_EMBEDDING_PROVIDER` selects the backend that serves embeddings, independently of `LLMWIKI_PROVIDER`. This makes split setups possible, such as Claude Agent SDK for generation with a local vLLM instance serving embeddings over its OpenAI-compatible endpoint. Valid values are `anthropic`, `claude-agent`, `openai`, and `ollama`. `minimax` and `copilot` expose no embeddings API, and naming one now fails with a clear error listing the valid values instead of an opaque failure from the provider's `embed()`. When the variable is set, the provider's own credential is required — `VOYAGE_API_KEY` for `anthropic` and `claude-agent`, `OPENAI_API_KEY` for `openai` — unless `OPENAI_EMBEDDINGS_BASE_URL` points at a self-hosted endpoint, which needs no key. Behaviour is unchanged when the variable is unset.

  Thanks to **@knew-inventai** for the request (#154).

  Changing the embedding backend invalidates the embedding index. It records the provider, model, and endpoint that produced its vectors, so the next `llmwiki compile` re-embeds every page. The model name alone is not enough to tell two backends apart — a local server answering to `text-embedding-3-small` and cloud OpenAI tag a store identically while producing vectors that do not share a space, and nothing downstream would notice. Moving between `anthropic` and `claude-agent` does not rebuild: both embed via Voyage with the same model.

  Set `OPENAI_EMBEDDINGS_API_KEY` to give a separate embeddings endpoint its own credential. Without it the embeddings client reuses `OPENAI_API_KEY`, which sends your cloud OpenAI key to whatever host `OPENAI_EMBEDDINGS_BASE_URL` names; llmwiki now warns when that happens, except on `localhost`. The warning redacts any credential carried in the endpoint URL itself, and the endpoint is hashed rather than stored verbatim in `.llmwiki/embeddings.json`.

  An index written before llmwiki recorded the endpoint carries only its model name. It is preserved while you run without `LLMWIKI_EMBEDDING_PROVIDER` or an endpoint override, so upgrading does not re-embed an existing project; under either override the model name cannot establish where the vectors came from, so the next compile rebuilds the index once and records the full configuration from then on.

- **`llmwiki rm <source>`** — Deletes a source and the concept pages derived exclusively from it, leaving pages another source also contributed to untouched. There is no confirmation flag; preview first with `--dry-run`, which takes no lock and changes nothing. `rm` refuses cleanly if another llmwiki process holds the project lock, and journals page deletes so a crash mid-removal recovers on the next `rm` or `compile` (#60).

  The plan is computed before the lock is taken, so `rm` recomputes which pages the source owns from fresh state under the lock and refuses the whole removal if anything moved in between — a page became shared, became exclusive, moved to another source, or was added. Nothing is deleted on a refusal; re-running plans against current state. `llmwiki watch` recompiles on any change under `sources/`, so this window is an ordinary workflow rather than a rare schedule.

  The source file is deleted before the pages, so a failed page batch leaves the file gone and its state entry behind. Re-running `rm` with the same name recognizes that pairing as an interrupted removal and finishes the job, rather than reporting "no source matches" while the pages are still on disk. A name occupied by something that is not a valid source — a symlink, a directory — is not treated as an interrupted removal.

  A kept page's body still cites the removed source, which `llmwiki lint` reports as a `broken-citation` error. `rm` warns whenever it keeps a page so the lint failure is not a surprise; it does not edit the citations.

  `rm` is now a reserved core CLI verb, alongside llmwiki's other top-level commands. A profile that declares a workflow keyed `rm` now fails validation at load instead of installing; rename the workflow to use that profile.
- **Optional `## Sources` section** — `LLMWIKI_SOURCES_SECTION=off`, or `--no-sources-section` on `llmwiki compile`, stops page generation from asking the model for a trailing `## Sources` section. Unset preserves the prompt byte-for-byte.

  This is for projects that render source attribution themselves. A page already carries its provenance twice — the `sources:` frontmatter, which the compiler builds from the source files it actually read rather than from anything the model writes, and the inline `^[file.md:1-5]` citation markers — so a consumer that displays either one shows the same list a third time in the prose. Nothing downstream reads the section: it is a prompt instruction only, and no linter, exporter, or citation rule parses it.

  Suppressing the request avoids matching a localized heading downstream: under `--lang` the model may translate `## Sources` along with the page. This changes the prompt instruction; it does not enforce the absence of a heading in model output.

  Setting or clearing this preference regenerates affected pages through the existing prompt-modifier fingerprint. Page provenance records `sourcesSection=off` when disabled. `PROMPT_VERSION` advances to `v3` to identify the implementation with a conditional Sources instruction; the default prompt text is unchanged.

### Fixed

- **A shared page kept by `llmwiki rm` could never be rebuilt** — `rm` records each kept slug in `state.frozenSlugs`, the same marker compile sets when it notices a deleted source, and that marker was terminal: `mergeExtractions` skipped a frozen slug outright and nothing removed a slug from the set. The page kept the removed source's prose and its citations permanently, `llmwiki lint` reported `broken-citation` at error severity on a page no command could repair, and deleting the page to force a rebuild lost it for good.

  A slug frozen because the current run's extraction failed is still skipped and preserved. A slug carried in persisted state is now a reconciliation marker instead: the page is rebuilt from whatever owners survive, with the removed source's contribution dropped, and a page no live source owns is orphaned rather than held. Fixes #194.

  Contributed by **@TigerOfCountryYao** (#171).

- **Interlink resolution corrupted prose containing `$` sequences** — when compile linked a page, it spliced the rewritten body back in with a string replacement, and `String.replace` interprets `$&`, `` $` ``, `$'` and `$$` there. A page reading `The PID is $$` lost a `$`; one containing a backtick-dollar had its own frontmatter spliced into the middle of the sentence; `$&` duplicated the body. Shell, sed, awk and Makefile pages carry those sequences as ordinary prose. The rewritten body is now inserted verbatim.

- **Changing the output language left existing pages untouched** — `llmwiki compile --lang Japanese` over an already-compiled project reported "Nothing to compile" and every page kept its previous language, because change detection classified a source by the SHA-256 of its bytes alone and a prompt modifier is not part of the source. The selected modifiers are now recorded in `.llmwiki/state.json`, and flipping one invalidates the pages it would have changed. Setting `LLMWIKI_OUTPUT_LANG` has the same effect as the flag.

  Pages also carry a `promptModifiers` frontmatter entry naming the modifiers active when they were generated, surfaced per page in the JSON export. `promptVersion` names the prompt implementation and is identical whether or not a modifier was selected, so it could not tell two such pages apart.

  A project that never set a modifier pays nothing on upgrade: its first compile records "none selected" and finds no difference. A project already running with `--lang` when it upgrades recompiles once, because a state file predating this cannot establish what its pages were generated under.
- **Wikilinks naming an existing page too briefly never resolved** — page generation writes a concept's short canonical name while the page it means carries a longer descriptive title, so `[[Argo CD]]` sat broken next to `argo-cd-image-update-ownership-model`. Extraction chooses page titles and generation chooses link text, independently and in that order, and nothing reconciled the two. Compile now runs a repair pass after interlink resolution that repoints a link when its slug prefixes exactly one page: `[[Argo CD]]` becomes `[[argo-cd-image-update-ownership-model|Argo CD]]`.

  Only the link target is rewritten; visible labels, code examples, frontmatter, and literal dollar sequences are preserved. A slug prefixing two live or pending pages is left alone, as is one prefixing none. Pending-only matches wait for approval, which retries repairs. Reads use compile's confined reader, dropping escaping paths and special files before their bytes can enter a write.

  Measured across five compiles of a mixed corpus (two PDFs plus five prose documents), this repaired 21.3% of broken wikilinks on a GPT-5-class model and 16.7% on `gpt-4o-mini`, with no page's prose changed.

- **Reasoning models could not be used at all** — the OpenAI provider hard-coded `max_tokens` on all three completion paths, and the o-series and GPT-5 families reject it: `Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.` The failure came back on the first extraction request, before any page was written, so those models were unusable rather than degraded. The field is now selected from the model id, with `LLMWIKI_OPENAI_TOKEN_PARAM` to force it for gateways that serve a reasoning model under a private id. The SDK has carried `max_tokens` as deprecated in favour of `max_completion_tokens` since 6.x.

  GPT-5.6 models default to `reasoning_effort: none` for Chat Completions tool compatibility. Older families keep their server default because they do not all accept `none`. `LLMWIKI_OPENAI_REASONING_EFFORT` overrides the effort with any of `none`, `minimal`, `low`, `medium`, `high`, or `xhigh`; the chosen model must support that value. These options apply to the shared OpenAI-compatible request paths, including completion, streaming, and tool calls.

  The default is deliberately not applied to the o-series: it accepts a tool-carrying request with the field absent, and rejects some of the values above, so guessing on its behalf would turn a working request into a 400. Set the variable to opt it in.

  An unrecognised value for either variable fails on the first request attempt with the accepted values named, before network access and without retry backoff. Models outside the detected reasoning families retain their previous request shape.

- **Windows: profile path validation rejected every declared directory** — on win32, `llmwiki template init` failed for every template with `entity directory must be under 'wiki/'`, any profile declaring a workflow `projectionFile` failed to load, and an entity directory declared as `wiki/` was wrongly accepted despite containing every reserved subtree — on win32 it was the only entity directory that loaded at all. Declared directories canonicalize to `/`-joined repo-relative paths, but the containment check built its prefix with the platform separator (`\` on Windows), so no nested path ever matched. The lexical profile-path checks now compare POSIX paths directly; native path confinement is unchanged. Reported and diagnosed by @squ1ddy (#163).

- **Windows: broken links in the generated wiki index** — the same separator bug on the output side. Entity-page links in `wiki/index.md` are built from `path.relative`, which emits `\` on win32, so a NESTED entity directory produced the unusable link `research\papers/foo.md`. Link targets are now normalized to POSIX. Single-level directories were unaffected, which is why this went unnoticed (#163).

- **Windows: native separators in public problem paths** — the same separator bug one layer further out, on the reported-problem surface. `EntityProblemView.path` is documented as project-relative portable content, but both producers returned `path.relative` output raw, so on win32 `llmwiki status`, the viewer, context packs, and the JSON export reported `wiki\notes\untitled.md` where the contract promises `wiki/notes/untitled.md`. Both now normalize to POSIX. The regression gate was widened to match: instead of naming the two symbols the first fix touched, it now requires every `path.relative` in the lexical profile layer to be routed through `toPosixPath` (#163).

- **`npm test` could not run on Windows at all** — vitest's global setup shelled out to `npx`, which is `npx.cmd` there and has not been resolvable by `child_process` without `shell: true` since the Node 22 hardening for CVE-2024-27980. The setup threw, collection aborted, and vitest reported the unrelated "No test files found". It now invokes the build directly with the running Node binary, needing no shell on any platform.

- **Embedding store dimensions after a full rebuild** — when the embedding model changed, the rebuilt store carried the previous vector dimension forward, so switching to a provider whose vectors have a different dimension failed validation on every subsequent compile and never recovered. The rebuilt store now takes its dimension from the newly written vectors.

- **A rebuilt-but-empty embedding index broke every query** — a rebuild with nothing eligible to embed persisted a store declaring `dimensions: 0`, and each later query asserted its query vector against that zero and threw. No compile rewrote the store, so it never recovered. A non-positive stored dimension is now treated as unknown, and a read with no candidates returns before embedding the query at all — which also drops a provider round-trip that could only be scored against an empty pool.

- **`OPENAI_EMBEDDINGS_API_KEY` was accepted at startup and then ignored** — the embeddings client was built only when `OPENAI_EMBEDDINGS_BASE_URL` was also set, so a configuration supplying just the dedicated key passed validation and then authenticated with the chat client's placeholder credential, failing later as a 401. The dedicated client is now built whenever either the endpoint or the key is configured.

- **A misconfigured `LLMWIKI_EMBEDDING_PROVIDER` failed late and inconsistently** — validation ran inside the embedding call, so the same typo made `llmwiki query` exit 1, made context retrieval degrade, and made compile warn, retry, and eventually quarantine the affected pages. An unusable name also fell through to the default model and was reported as "the index was built with a different model", which described the wrong problem. The provider guard now checks it at startup, before any work begins, alongside the chat provider's credentials.

## [1.1.0] - 2026-07-15

Adds a security-first template distribution ecosystem — publishers sign and distribute profile templates offline, and consumers discover, install, update, and verify them through explicitly trusted taps — plus a guided path for authoring a first profile and the `llmwiki status` command. Every addition is opt-in; projects that do not use templates, taps, or profiles are unaffected.

### Added

- **Guided profile authoring** — `llmwiki profile init <profile-id> --entity <type>` scaffolds the smallest useful editable profile and a typed page. It validates before writing, serializes concurrent project mutations, and refuses to reinterpret an existing profile or typed corpus. There is no force mode, and a failed scaffold cleans up only the directories it created. A new "Build your first profile" guide and an interactive profile explorer teach the workflow end to end.
- **Template lifecycle and signing foundations** — template status and read-only update planning with exact historical release resolution, local-drift detection, profile-identity protection, and compatibility audits across pages, artifacts, review history, and workflow state. Update plans are advisory and re-verified under lock. Ed25519 signing and provenance underpin the distribution surfaces below.
- **Signed template taps and remote discovery** — configure explicitly trusted template taps, refresh signed catalogs, and search, inspect, and verify signed package evidence without installing or changing a profile. The tap layer is read-only and network-facing, with exact-origin fetch confinement, continuity state, and cache re-verification.
- **Secure remote install and update** — install, inspect, and update signed templates discovered through taps. Packages resolve from cryptographically verified tap evidence; identity and revocation are rechecked under lock before any mutation; non-interactive installs require explicit consent; and updates refuse incompatible corpus changes, local profile drift, pending review candidates, and active workflow runs.
- **Template publisher workflow** — `llmwiki template publish init | add | build | rotate | revoke` builds signed, verifiable, offline distributions. Private keys are exclusively created, stored `0600`, read no-follow, and never leave the workspace or appear in the manifest. `build` verifies the whole distribution as a consumer would before publishing and commits the sequence last, so a crash leaves the workspace at its prior sequence. `--refresh` renews an expiring index under a fresh lifetime, and a key rotation re-signs every package while content-addressed filenames never change. The output directory must live outside the workspace and be empty or a prior distribution of the same tap.
- **Offline publisher verification** — `llmwiki template publish verify <directory>` verifies a signed distribution using the production tap-index and package parsers and Ed25519 verification with an independently selected tap key.
- **`llmwiki status` command** — a readable snapshot of page and source counts, last compile time, stale and orphaned pages, pending changes, the review queue, active profile, and state-file health, with a next-command hint on each problem line. The status snapshot was previously reachable only over MCP (`wiki_status`) and the SDK (`status()`).

## [1.0.0] - 2026-07-10

Introduces Configurable Lifecycle Profiles (CLP): declarative, fail-closed domain packs that turn llmwiki from a fixed two-directory compiler into a reusable substrate for typed entities, relations, lifecycle gates, workflows, artifacts, connectors, and installable templates. Projects without a profile retain the pre-CLP default behavior byte-for-byte across the guarded surfaces.

### Added

- **Configurable Lifecycle Profiles** — `.llmwiki/profile.json` can declare typed entity directories, field contracts, retrieval policy, relation types, lifecycle state machines, transition evidence, content tiers, workflows, actions, artifact types, and connector bindings. The same validated profile drives CLI, SDK, MCP, status, lint, context, viewer, and export behavior without domain-specific branches in core.
- **Typed relations and lifecycle gates** — append-only typed relations, endpoint validation, standing drift checks, relation-count preconditions, evidence requirements, and artifact-reference requirements are enforced on every state-entry write surface and surfaced again by read-side health checks.
- **Workflow harness and actions** — declared workflows run through start, advance, status, submit, gate approval, fail, resume, cancel, adapt, event history, and derived projections. Page, relation, lifecycle-transition, and artifact outputs share the same trust and typed-validation floors.
- **First-class artifacts** — profile-declared JSON and text artifacts are confined, size-capped, schema-validated, hash-pinned, journaled, and referenceable from typed fields. CLI and SDK writes require trusted authority; MCP verification exposes health and manifest metadata without artifact bodies.
- **First-party connector substrate** — compiled-in connectors stage typed review candidates through a hardened network boundary with host allowlists, DNS/IP confinement, redirect and decompression limits, content fencing, host-computed provenance, idempotency, rate limits, and review-time body-hash pinning. The AutoSci template ships with the Crossref DOI connector.
- **Profile-aware OKF exchange** — OKF export carries profile and relation data, while import routes typed pages and relations through the profile-aware planner instead of bypassing field, lifecycle, trust, or artifact gates.
- **Profile templates** — `llmwiki template list|inspect|init` installs validated declarative packages without adding template resolution to the profile loader. `autosci` and `newsroom` ship as built-in examples; local template files use the same fail-closed validator. Template locks are advisory provenance only and never grant authority.
- **AutoSci and Newsroom packs** — AutoSci provides a practical research workflow with 12 entity types, 12 relations, five workflows, seven artifact types, and Crossref import. Newsroom provides a deliberately dissimilar editorial workflow that demonstrates the same substrate outside research.
- **Richer eval diagnostics** — eval reports now include a per-page health distribution for locating the weakest pages and graph-health metrics for connectivity, isolation, and relation structure.
- **Batch embeddings** — page and chunk embeddings use provider-native batches with bounded sub-batches, integrity checks, transient retry and sequential fallback behavior, provider-specific document/query intent, and optional strict failure handling through `LLMWIKI_EMBED_STRICT`. `LLMWIKI_EMBED_BATCH_SIZE` controls batch size within provider caps.
- **Parallel compilation** — concept extraction and page generation share a configurable concurrency cap. Use `--concurrency <n>` or `LLMWIKI_COMPILE_CONCURRENCY`; the CLI, refresh/watch/quickstart paths, and SDK compile options use the same bounded setting.
- **Verbose command diagnostics** — `--verbose` and `LLMWIKI_VERBOSE` expose per-step detail for compile, refresh, ingest, query, context, quickstart, import, and export while preserving JSON stdout purity and quiet-mode precedence.
- **Crash-visible compile recovery** — generated page mutations are journaled and applied as bounded batches. Incomplete compiles surface across status, lint, viewer, export, context, and SDK reads, and `llmwiki recover` can restore the recorded pre-state without rerunning compilation.
- **`llmwiki state reset`** — a recovery command for a `.llmwiki/state.json` written by a newer llmwiki version. It backs the file up to `state.json.bak` and removes it so the next compile starts fresh. It refuses by default and prints what it will do; pass `--yes` to apply. The reset works even on an unreadable too-new or corrupt state file.
- **Typed-page semantic search** — typed entity pages (e.g. `papers/my-paper`) are now embedded under their qualified `<entityType>/<slug>` id and participate in `query`, MCP/SDK search, and agent context packs alongside concepts and queries. A concept `foo` and an entity page `papers/foo` no longer share an embedding key and can no longer collide.
- **`retrieval.includeInSearch` / `retrieval.includeInContext` enforcement** — an entity type that opts out of both flags is never sent to the embedding provider and never appears in semantic search results. This acts as a per-type privacy and cost control: pages whose type declares `retrieval.includeInSearch: false` are excluded from the embedding index, and pages whose type declares `retrieval.includeInContext: false` are excluded from agent context packs entirely.

### Changed

- Compile now confines the wiki files it reads back into LLM prompts and page bodies. Wiki content must resolve UNDER the project root: a wiki file (`wiki/index.md`, `wiki/concepts/<slug>.md`, `wiki/queries/<slug>.md`) that is a symlink whose target escapes the project root is unsupported. It is dropped — never read, never sent to an LLM provider, never re-emitted into a written page — its escaping path is named in a prominent warning, and the read proceeds as if the file were absent (extraction uses an empty index; seed/resolution/index generation/MOC skip the page). An escaping-symlink wiki file is never silently followed; remove or retarget the symlink so its content lives under the project root to compile that file.
- llmwiki now fails closed when `.llmwiki/state.json` was written by a newer llmwiki version: instead of risking a misread or overwrite of a forward-incompatible layout, commands report a clear error. Use `llmwiki state reset --yes` to back up and reset the file, or upgrade llmwiki to read the project as-is.
- The embedding index format advances from v2 to v3, adding the qualified-key layout required for typed-page embeddings. The upgrade runs automatically on the next `compile` (or any embedding-writing command). Until the upgrade runs, semantic search reports an "embedding index outdated — run compile" notice while lexical search continues to work unchanged.
- Failed or interrupted embedding refreshes now persist a bounded per-page retry list that drains on subsequent compile, review-approval, and OKF-refresh paths. Pending or unreadable refresh state is surfaced by status and lint instead of being silently dropped.
- Eval health scoring now uses the canonical lint rule set. Stale pages therefore reduce `health.score` when freshness data is available; projects that gate on `health_score` may observe a lower score until stale pages are refreshed.
- Production discovery now lists only connectors explicitly marked as template-installable; the internal offline fixture connector remains available to substrate tests but is not presented as a user-facing integration.
- Parser, sanitizer, MCP, viewer, and test-tool dependencies were updated to patched releases; the release dependency audit reports zero known vulnerabilities.

### Fixed

- **Ollama structured tool calls** — Ollama now uses its native `POST /api/chat` JSON-schema format for concept extraction and other structured calls instead of the OpenAI-compatible tool-call path that could double-encode arrays and silently produce no pages. Reverse-proxy path prefixes, timeout handling, invalid hosts, HTTP failures, and empty responses are handled explicitly; defensive concept parsing also accepts string-encoded arrays.
- **Bare-number citations** — compile repairs unambiguous in-range markers such as `^[81]` to include their source filename and drops ambiguous or hallucinated bare line numbers before writing a page, preventing broken `Source not found: 81` callouts.

### Security

- Profile loading, connector ingestion, artifact storage, workflow outputs, typed OKF import, event journals, and template installation fail closed on malformed, unreadable, escaping, or unverifiable state.
- Connector-fetched and non-built-in template content is treated as untrusted data. Connector output is staged, fenced on agent-facing surfaces, and cannot become live without review and a hash pinned to the exact reviewed body.
- The default profile remains the implicit no-file behavior. Templates are install-time materialization only; advisory template metadata cannot skip profile validation or elevate write authority.
- npm releases use GitHub OIDC Trusted Publishing, check out an explicit public commit, verify version and documentation consistency, refuse existing versions, run build/test/package gates, and confirm the published package's `gitHead` without a long-lived npm token.

### Contributors

Thanks to **@dohu012** for contributing the per-page health distribution and graph-health additions to the eval harness in PRs #96 and #140, and to **@JulianKominovic** for the Ollama native structured-tool-call fix in PR #145.

## [0.11.0] - 2026-06-16

Extends Open Knowledge Format support beyond the CLI: in-process SDK and MCP access to the OKF round-trip, and faithful reconstruction of an imported foreign bundle's original nested paths on re-export.

### Added

- **OKF SDK access** — `createWiki().exportOkf({ out? })` and `importOkf(dir, { dryRun?, trusted? })` run the OKF export/import round-trip in-process and return structured reports, with warnings and skips surfaced as data rather than console output. `OkfExportReport` and `OkfImportReport` are exported from the package types.
- **OKF MCP tools** — `llmwiki serve` now registers `export_okf` and a staging-only `import_okf`, bringing the server to 11 tools. `import_okf` previews a bundle with `dryRun` or stages it as review candidates; it exposes no trusted live-write path to agents, and its bundle path is confined under the project root.
- **Nested-path reconstruction on OKF re-export** — imported foreign OKF pages re-export at their original bundle-relative path (for example `tables/customers.md`) instead of `concepts/<slug>.md`, and native-to-foreign links round-trip. Paths that are unsafe, URL-unsafe, non-`.md`, reserved, escaping, or contested fall back to the slug path with a warning.

### Changed

- OKF link reversal now restores `[[wikilinks]]` from any bundle-relative `.md` link that resolves to a known imported page, not only `concepts/` and `queries/` slug links.
- OKF export refuses dangerous output targets — the filesystem root, the project root, directories inside `.git`, and non-empty directories that are not already OKF bundles — before writing, and wholesale-clears a recognized prior bundle while refusing any nested `.git`. All bundle writes are realpath-confined to the output directory.

### Contributors

No external contributors in this release.

## [0.10.0] - 2026-06-14

Adds a review-policy gate for generated knowledge, a full Open Knowledge Format (OKF) export/import round-trip, and a Mintlify documentation site.

### Added

- **Review policy** — `.llmwiki/config.json` can now hold risky generated pages for review during normal `compile` and `refresh --stale` runs. Policies can hold low-confidence, contradicted, schema-violating, provenance-violating, or all pages. Held candidates record structured reasons, and `review list` / `review show` surface those reasons for reviewers.
- **Open Knowledge Format export** — `llmwiki export --target okf [--out <dir>]` writes an OKF-style bundle with `index.md`, per-page `concepts/` and `queries/` docs, copied cited references, and a date-grouped `log.md`. OKF export is opt-in because it writes a directory bundle rather than a single file.
- **Open Knowledge Format import** — `llmwiki import --okf <dir> [--dry-run] [--trusted]` reads OKF bundles. The default path stages imported pages as review candidates; `--dry-run` previews the plan without writes; `--trusted` writes valid pages directly into `wiki/` for bundles you already trust.
- **OKF re-export honesty** — imported foreign OKF pages preserve raw foreign `type` values and producer-specific frontmatter while refreshing llmwiki's own `x-llmwiki` metadata. Re-export derives standard fields such as title, description, tags, and timestamp from the current page so local edits are reflected.
- **Mintlify documentation site** — product documentation now lives under `docs/`, with dedicated pages for getting started, CLI commands, core concepts, configuration, guides, and troubleshooting.

### Changed

- OKF import marks imported pages with durable imported provenance, including an `okf:<bundle>` source token, original OKF path, and original OKF frontmatter snapshot.
- The review queue now supports imported candidates in addition to forced and policy-held candidates.

### Fixed

- The committed `node_modules` symlink was removed from the repository, so fresh clones and worktrees can use a normal `npm ci` install without inheriting a missing parent-level dependency tree.

### Contributors

No external contributors in this release.

## [0.9.0] - 2026-06-08

Adds an end-to-end source-freshness loop — detect stale pages, surface them everywhere, and repair them with a targeted recompile — plus an in-process SDK with source-backed write APIs, a JSON export bridge contract for downstream importers, richer eval metrics, rule-candidate extraction, and a local-login Claude Agent provider.

### Added

- **Source freshness** — `llmwiki lint` flags pages whose sources changed (`stale`) or were all deleted (`orphaned`) since the last compile, computed on demand from `.llmwiki/state.json` and the current `sources/`. Freshness is surfaced across MCP (`wiki_status` stale/orphaned lists and a `stateStatus` field, plus `get_context_pack`), context packs (per-page `freshnessStatus`/`contradicted`/`archived` and a `stale-page` warning), the local viewer (STALE/ORPHANED/CONTRADICTED/ARCHIVED badges, a per-axis filter, health-pane counts, and a corrupt-state banner), the JSON export, and `llmwiki next`.
- **`llmwiki refresh --stale [--dry-run]`** — a targeted recompile that repairs stale/orphaned pages by recompiling their changed owning sources and cleaning up deleted owners, while deliberately skipping unrelated new sources. `--dry-run` previews the plan with no LLM calls and no writes; cleanup-only refreshes require no API key.
- **JSON export bridge contract** — `llmwiki export --target json --project-id <id>` adds per-page `path`, `kind`, advisory confidence/provenance, flattened citations, aliases, and freshness so downstream importers (e.g. [`@atomicmemory/llmwiki`](https://github.com/atomicstrata/atomicmemory/tree/main/packages/llmwiki)) can ingest pages as durable memory records.
- **Eval over MCP** — a `run_eval` MCP tool (the fast suite needs no API key; the full suite LLM-judges a sample of citations), plus read-only `llmwiki://eval/report` and `llmwiki://eval/history` resources.
- **Eval source-utilization metrics** — source-utilization and citation-depth dimensions, surfaced source warnings, a frame-safe report, and a `source_warnings_max` CI gate.
- **Rule-candidate extraction** — extract reusable rule candidates from sources with review/approve and a JSON export pipeline.
- **In-process SDK** — `createWiki()` exposes the compiler in-process, with source-backed write APIs (`writeStatus`, `listSources`/`getSource`/`deleteSource`) for programmatic callers.
- **Claude Agent SDK provider** — a provider that authenticates through a local Claude Code login and uses bundled plan tokens, so no separate API key is required.
- **Alias-aware wikilinks** — the viewer resolves a `[[term]]` link to any page that declares `term` in its `aliases` frontmatter, not just an exact slug match.
- **Append-only activity journal** — an append-only `log.md` records ingest, compile, review, and export activity.

### Changed

- Upgraded core dependencies — zod 3 → 4, openai 4 → 6, and `@anthropic-ai/sdk` 0.39 → 0.101 — and bumped the default model to `claude-sonnet-4-6` (the previous default was deprecated).

### Fixed

- Three read-only paths (`wiki_status`, the `llmwiki://state` MCP resource, and the viewer startup snapshot) no longer write a `.bak` file when `.llmwiki/state.json` is corrupt; corrupt and missing state are now surfaced explicitly instead of being swallowed.
- `wiki_status` derives pending source changes from the freshness snapshot instead of running a redundant second source-hash pass.

### Contributors

Thanks to **@alvins82** for the Claude Agent SDK provider (#81) and the append-only activity journal (#85), **@dohu012** for source-utilization and citation-depth eval metrics (#86), and **@joshuaknipe** for the `run_eval` MCP tool and eval resources (#74).

## [0.8.0] - 2026-05-26

Adds guided project next steps, one-command quickstart, agent-ready context graph packs, a viewer graph route, and the first eval harness for measuring wiki quality over time.

### Added

- **`llmwiki next`** — inspects the current project and recommends the next useful command. Human output is concise; `--json` emits a stable envelope for agents.
- **`llmwiki quickstart <source>`** — ingests one source, compiles the wiki, and opens the local viewer when pages are ready. Supports `--review`, `--no-open`, `--provider`, `--lang`, and `--json`.
- **`llmwiki context "<prompt>"`** — builds an agent-ready evidence pack with primary pages, semantic chunks when available, graph neighbors, citations, gaps, warnings, and suggested actions. `--include-sources` can add path-confined source windows.
- **MCP `get_context_pack`** — exposes the same v1 context-pack envelope over MCP. It packages evidence for agents; `query_wiki` remains the answer-generation tool.
- **Viewer graph route** — the local web viewer now includes a force-directed graph at `#/graph`, plus navigation polish so graph/page/sidebar state stays in sync.
- **`llmwiki eval`** — measures wiki health score, citation coverage, citation precision, corpus stats, regression deltas, and optional LLM-as-judge citation support. Includes `eval report`, `eval history`, `eval judgements`, and `eval cache` subcommands.
- **Eval thresholds** — `.llmwiki/eval/thresholds.yaml` can gate health, citation coverage, citation precision, and full-suite citation support scores in CI.

### Fixed

- **Pipe-alias wikilinks** — `[[slug|Display Text]]` is now detected correctly by lint and viewer link tooling.
- **Source-path confinement in eval** — citation-support judging resolves source paths through a shared confinement helper, including encoded traversal edge cases.
- **Eval cache invalidation** — citation judgements include judge configuration in the cache key, so changing model/provider settings re-judges affected claims instead of reusing stale scores.
- **Sample validation in eval** — invalid `--sample` values fail loudly instead of falling through to surprising sampling behavior.
- **Contributor docs** — upstream remote setup now points at the current `atomicstrata` GitHub org.

### Changed

- **Fallow upgraded to 2.82.0** with follow-on code-health cleanup across CLI, viewer, adapters, watch, and tests. The CI action is pinned to the matching signed release so binary verification uses embedded platform digests rather than unauthenticated GitHub API lookups.

### Test infrastructure

- Hardened the basename-collision CLI tests with explicit timeouts.
- Hardened local Vitest timeouts for subprocess-heavy integration tests.
- Changed the npm publish preflight to run release-doc checks, build, and a dry-run package check; the full test suite remains enforced by CI.
- Added coverage for quickstart/next JSON envelopes, context packs, MCP context packs, graph rendering, eval reports/history/cache/thresholds, and release-doc checks.

### Contributors

Thanks to **@joshuaknipe** for a major release's worth of contributions: pipe-alias wikilink fixes (#61), upstream docs cleanup (#62), the viewer graph route (#63), and the eval harness with health scoring, citation quality, and corpus stats (#67).

## [0.7.0] - 2026-05-18

Adds the first local web viewer for compiled wikis, a GitHub Copilot provider, and a persisted lint summary that lets the viewer report wiki health without re-running lint on every page load.

### Added

- **`llmwiki view`** — starts a local read-only web viewer for the current project. The viewer includes a sidebar grouped by concepts and saved queries, a dashboard home, markdown rendering, wikilinks, title/body search, page metadata, health counts, and provenance/citation support rails.
- **Citation chips in the viewer** — paragraph citations and claim-level source ranges render as visible chips. On loopback binds, chips can include local editor links for source-line context; LAN binds omit filesystem paths and editor links.
- **Secure-by-default local server** — `view` binds to `127.0.0.1` by default, uses an OS-assigned port unless `--port` is provided, and requires `--host <host>` and `--allow-lan` together before binding beyond loopback. The server applies pinned CSP / CORP / nosniff / referrer headers, Host / Origin / Sec-Fetch checks, and path confinement for all served files.
- **Viewer health payload** — `/api/health` exposes cheap project counts, pending review count parity with MCP `wiki_status`, and the latest cached lint summary when available.
- **GitHub Copilot provider** — `LLMWIKI_PROVIDER=copilot` uses the GitHub Copilot API with `GITHUB_TOKEN=$(gh auth token)` from an OAuth token that has the `copilot` scope. Copilot supports chat/tool calls but does not expose embeddings, so embedding-dependent semantic search should use another provider.

### Changed

- **`llmwiki lint` now writes `.llmwiki/last-lint.json`** after each completed lint run so the viewer can show a recent lint summary without running lint on every page load.
- **Shared wiki page collection** — export and viewer collection now share the lower-level wiki collector while preserving each surface's own filtering and payload shape.

### Test infrastructure

- Added subprocess, path-safety, sanitizer, accessibility, JS DOM, pack-asset, and server-security coverage for the viewer. Tests grew from 632 to 850 in this release.

### Contributors

Thanks to **@cadamsdev** for contributing the GitHub Copilot provider in PR #55.

## [0.6.0] - 2026-05-02

Adds session-history ingest (Claude / Codex / Cursor exports), configurable output language, and a defensive cap that prevents `compile` from crashing on popular concepts. Closes a batch of CJK / collision / silent-loss bugs in the ingest path. Tightens `compile --review` so candidates carry both schema AND provenance lint findings before approval. Extracts a shared `ProvenanceMetadata` shape and removes an unreliable LLM extraction-time estimate in favour of body-derived counts.

### Added

- **`llmwiki ingest-session <path>`** — imports AI coding-session exports as wiki sources. Auto-detects three formats: Claude (`.jsonl`), Codex (`.json`), Cursor (`.json`, both `tabs` and flat schemas). Single file or whole directory. Each session lands in `sources/<slug>.md` with frontmatter recording the adapter, source path, ingest timestamp, and (where available) session start/end times. Adapter validation requires ≥ 1 user-or-assistant turn — recognised-but-empty exports fail loudly instead of producing a content-free page.
- **`LLMWIKI_OUTPUT_LANG` env var + `--lang <code>` CLI flag** on `compile` and `query`. When set, every prompt builder (extraction, page generation, seed page, query answer) appends `Write the output in <lang>.` to the system prompt. Unset preserves current behaviour byte-for-byte. Useful for `--lang Chinese`, `--lang Japanese`, etc.
- **`compile --review` provenance lint** — review candidates now carry both `schemaViolations` and `provenanceViolations` (malformed claim citations, broken-source / out-of-bounds line spans). `review show` prints both blocks. Reviewers see citation issues before approving a page rather than discovering them on a later compile.
- **`npm run fallow:ci`** — contributor script that runs `fallow` with the same `--changed-since <PR-base-sha>` scoping the GitHub Action uses, so most CI fallow findings surface locally before pushing. Documented in CONTRIBUTING.md (including the fork-workflow `upstream/main` resolution and the platform-binary parity caveat).

### Fixed

- **Non-ASCII filename ingest** (#35) — `slugify` previously used `\w` without the `/u` flag, so titles like `测试文档` collapsed to the empty string and `ingest` wrote `sources/.md` (a dotfile that subsequent CJK ingests would overwrite). `slugify` now uses Unicode property escapes (`\p{L}`, `\p{N}`); pure-emoji titles that still strip to `""` fail with an actionable error rather than writing a dotfile.
- **Same-basename source collision** (#36) — two distinct sources slugifying to the same name (e.g. `a/notes.md` and `b/notes.md`) used to silently overwrite. `saveSource` now checks for the collision and falls through to `<slug>-<8-hex-of-source>.md` when the existing file's frontmatter `source` doesn't match. Re-ingesting the same source still overwrites in place — no duplicate accumulation.
- **Compile crash on popular concepts** (#39) — `mergeExtractions` used to concatenate every contributing source's full content into the page-generation prompt. Linear in source count; reliably blew past the LLM provider's context window once many sources discussed the same topic. New defensive cap (`LLMWIKI_PROMPT_BUDGET_CHARS`, default 200,000) gives every contributing source a fair share of the budget when the raw total would overflow, with a clear truncation marker. Typical workloads stay byte-identical.
- **Body-derived `excess-inferred-paragraphs`** — the lint rule used to trust an LLM-estimated `inferredParagraphs` frontmatter field when present, falling back to body counting. The estimate was made before the page even existed and routinely disagreed with what the model actually produced. The rule now unconditionally counts uncited prose paragraphs in the rendered body, with Unicode-aware prose detection (`\p{L}`) so pages produced via `--lang Chinese` etc. are correctly counted. Legacy `inferredParagraphs` frontmatter values are intentionally ignored.

### Changed

- **`ProvenanceMetadata` is now a single shared interface** in `src/utils/types.ts` that both `ExtractedConcept` and `WikiFrontmatter` extend. Drops the duplicate private declaration that had drifted into `src/utils/markdown.ts`. JSON shapes serialised on disk and over the LLM tool boundary are byte-identical to before — pure refactor.
- **`inferredParagraphs` is no longer written to frontmatter or sent to the LLM extractor**. The field has moved entirely to body-derived lint at lint time. Old on-disk pages with the field still parse — the loader just ignores the unrecognised key.
- **`CompileResult.pages` now includes seed-page slugs** alongside concept-page slugs. Seed pages used to land on disk silently and stay absent from the result; downstream consumers (MCP, embeddings, programmatic callers) had no way to discover them without scanning `wiki/`. They're also threaded into `finalizeWiki` so `resolveLinks` and `updateEmbeddings` cover them.
- **Lint helper dedupe** — `checkSchemaCrossLinks` (on-disk walker) now delegates to `checkPageCrossLinks` (per-page) so the `schema-cross-link-minimum` rule lives in exactly one place.

### Test infrastructure

- **`useIngestWorkspaces` and `useAimockLifecycle.findSystemPromptByUserMessage`** composables in `test/fixtures/` consolidate temp-workspace and aimock recording boilerplate that had drifted across multiple integration tests.
- Tests grew from 480 (post-0.5.1) to 632 in this release.

### Contributors

Thanks to **@lllcccwww** for filing four high-quality bug reports back-to-back (#35, #36, #37, #39) — every one had a clear repro and pointed at the offending file:line, which made the fixes obvious. Also thanks to **@babysource** for asking about embedding configuration (#42) and **@ishan5ain** for volunteering to take on the read-only Web UI roadmap item (#38).

## [0.5.1] - 2026-04-27

Patch release fixing a CLI startup crash that broke 0.5.0 for everyone installing via npm.

### Fixed

- **Startup crash on `llmwiki <any-command>`** — 0.5.0 imported `youtube-transcript/dist/youtube-transcript.esm.js` (a deep subpath that worked around a broken `main` entry in v1.3.0). v1.3.1 added a proper `exports` map that no longer exposes that subpath, so any `npm install -g llm-wiki-compiler@0.5.0` produced `ERR_PACKAGE_PATH_NOT_EXPORTED` on first command. Switched to importing from the package root (which the new `exports` map covers) and bumped `youtube-transcript` to `^1.3.1`.

### Contributors

Thanks to **@lllcccwww** for reporting (#33) and **@ishan5ain** for the fix (#34) — both very fast turnarounds.

## [0.5.0] - 2026-04-27

Adds multimodal ingest (images, PDFs, transcripts) and chunk-level semantic retrieval with reranking and a `--debug` view. Also raises the minimum Node version to 24 so the project can use modern test-mocking tooling that depends on Node 24+ APIs.

### Added

- **Multimodal ingest** — `llmwiki ingest` now accepts images (vision via the active LLM provider), PDFs (text + metadata via lazy-loaded `pdf-parse`), and transcripts (`.vtt`, `.srt`, plus content-sniffed `.txt` that requires repeated speaker dialogue or anchored timestamps so plain notes aren't misclassified). Each source records its `sourceType` in frontmatter (`web` | `file` | `image` | `pdf` | `transcript`). YouTube transcript URLs are auto-routed.
- **Chunk-level semantic retrieval** — the embedding store gained an optional v2 `chunks` schema. Pages are split on paragraph + heading boundaries (with size guardrails), embedded individually, and reused across compiles when their content hash hasn't changed. Query routing prefers chunk hits, falls back to page-level retrieval and full-index selection.
- **BM25 reranking** over chunk candidates, blending 0.5x cosine similarity with BM25 score so semantic ranking still matters when the query has no overlapping terms.
- **`llmwiki query --debug`** prints the top chunks (slug, score, snippet) and pages selected, so users can audit retrieval decisions. The MCP `query_wiki` tool accepts a `debug` arg too.
- **Empty-store cold-start** — an empty v1 or v2 store with live wiki pages now triggers a full chunk embedding on next compile (previously, embeddings would only update when an existing slug changed).
- **`@copilotkit/aimock` test infrastructure** with `mockClaudeEnv` / `mockOpenAIEnv` / `useAimockLifecycle` helpers. CLI subprocess tests can now stub LLM endpoints deterministically — closes the recurring "no subprocess test for the compile/query happy path" gap that codex flagged across review-queue, schema-layer, confidence-metadata, and chunked-retrieval.

### Changed

- **Minimum Node version raised from 18 to 24.** `engines.node` is `>=24`, the tsup target is `node24`, and CI runs only on Node 24. Users on older Node should pin to `<0.5.0` until they can upgrade their runtime.
- `pdf-parse` is dynamically imported so the cost of loading pdfjs-dist is paid only when a PDF is actually being ingested.

### Test infrastructure

- New `runCLI` / `expectCLIExit` / `expectCLIFailure` / `formatCLIFailure` helpers in `test/fixtures/run-cli.ts` capture full subprocess diagnostics (code, signal, killed, message, stdout, stderr, args, cwd) on assertion failure — flakes now surface their root cause without rerunning.
- `vitest globalSetup` builds dist once before the suite runs, eliminating the per-test `tsup --clean` race that caused intermittent CI flakes.
- Tests grew from 391 to 477 in this release (and to 519 once export-bundle lands as a follow-up).

## [0.4.0] - 2026-04-25

Adds claim-level source-range provenance, a first-class schema layer for typed page kinds, configurable provider request timeouts, and a slug-based wikilink format that resolves reliably in Obsidian.

### Added

- **Claim-level provenance with source ranges** — citations can now pin specific lines: `^[paper.md:42-58]` (colon form) or `^[paper.md#L42-L58]` (GitHub anchor form). Single-line `^[paper.md:7]` works too, as do mixed multi-source markers like `^[a.md, b.md:1-3]`. The legacy paragraph form `^[paper.md]` continues to work unchanged.
- **`extractClaimCitations(body)`** returns structured `{ raw, spans: [{ file, lines? }] }` records for tooling. **`inspectProvenance(body)`** groups spans by source file (deduped), useful for "this page draws from" UIs.
- **`checkBrokenCitations`** lint rule now flags out-of-bounds spans (e.g. `^[src.md:42-58]` against a 3-line source) with cached per-file line counts so a page with many spans into the same source only reads it once.
- **`checkMalformedClaimCitations`** new lint rule catches malformed entries: non-numeric ranges (`:abc-xyz`), half-baked hash forms (`#X9`), line `0`, and reversed ranges (`5-3`). Semantic invalidity is rejected at parse time so `extractClaimCitations` doesn't return impossible spans.
- **First-class schema layer** for typed page kinds. Projects can declare `.llmwiki/schema.json|yaml|yml` (or `wiki/.schema.yaml|yml`) defining page kinds (`concept`, `entity`, `comparison`, `overview`), per-kind `minWikilinks`, and seed pages.
- **`llmwiki schema init`** writes a starter schema file. **`llmwiki schema show`** prints the resolved schema and its source path.
- **`schema-cross-link-minimum`** lint rule enforces per-kind link expectations.
- **Schema-driven seed pages** are generated during compile and run on the early-return path too, so adding a seed-page entry triggers its creation on the next `compile` even when no source files changed.
- **Review-mode schema violations** — `compile --review` runs in-memory schema lint per candidate and stamps any violations onto the candidate JSON. `review show <id>` prints a "Schema violations" block when present.
- **Configurable provider request timeouts** — `LLMWIKI_REQUEST_TIMEOUT_MS` (provider-agnostic) and `OLLAMA_TIMEOUT_MS` (Ollama-specific) override the per-request timeout. Defaults: 10 minutes for OpenAI (matches the SDK), 30 minutes for Ollama (better suited to local models).
- **Slug-based wikilinks** — index, MOC, and the in-body wikilink resolver now emit `[[slug|Title]]` so Obsidian targets the file directly regardless of whether the slug differs from the display title.
- **Test infrastructure for subprocess CLI tests** — `runCLI`/`expectCLIExit`/`expectCLIFailure`/`formatCLIFailure` helpers in `test/fixtures/run-cli.ts` capture full subprocess diagnostics (code, signal, killed, message, stdout, stderr, args, cwd) so flakes surface their root cause without rerunning. dist/ is built once via `vitest globalSetup` so parallel workers don't race on `tsup --clean`.

### Changed

- `extractCitations(body)` continues to return a flat filename list for backward compatibility, but is now backed by `extractClaimCitations` and strips span suffixes when collecting filenames.
- `WikiFrontmatter.kind` references the canonical `PageKind` type from `src/schema/types.ts` via `import type` (no runtime cycle).
- `compile --review` defers seed-page generation and `finalizeWiki` to honor the no-`wiki/`-mutation contract.

### Contributors

Thanks to **@ludevica** for #15 (slug-based wikilinks) and **@BenGSt** for reporting the Ollama timeout (#11).

## [0.3.0] - 2026-04-23

Adds a candidate review queue for `compile` and richer epistemic metadata on compiled pages.

### Added

- **Candidate review queue** — `llmwiki compile --review` writes generated pages to `.llmwiki/candidates/` instead of mutating `wiki/`. New subcommands `llmwiki review list|show|approve|reject` let you inspect each candidate before it lands. `approve` writes the page and refreshes index/MOC/embeddings; `reject` archives the candidate to `.llmwiki/candidates/archive/`. MCP `wiki_status` exposes `pendingCandidates` so agents can see queue depth.
- **Confidence and contradiction metadata** — compiled pages can carry optional frontmatter fields (`confidence`, `provenanceState`, `contradictedBy`, `inferredParagraphs`). When multiple sources merge into one slug, metadata is reconciled (`min` confidence, `provenanceState = 'merged'`, union of `contradictedBy` deduped by slug, `max` `inferredParagraphs`).
- **Three new lint rules** surface the new metadata: `low-confidence`, `contradicted-page`, `excess-inferred-paragraphs`.
- **Multi-source citation parsing in lint** — `^[a.md, b.md]` now validates each filename independently and only reports the missing one(s).
- **Husky pre-commit and pre-push hooks** — pre-commit runs `fallow` + `tsc --noEmit`; pre-push runs `npm run build` + `npm test`. Devs get fast feedback on commit and full validation before push.

### Changed

- Pre-commit/pre-push hooks pin `fallow` to `2.42.0` locally (devDep) and in CI to keep complexity thresholds stable across the team.
- `compile`'s page rendering extracted into `src/compiler/page-renderer.ts` so both direct writes and candidate generation reuse the same renderer.
- `vitest.config.ts` excludes `.claude/**` so `npm test` from the main checkout doesn't discover sibling worktrees.

### Concurrency

- `review approve` and `review reject` acquire `.llmwiki/lock` (the same lock `compile` uses) and re-read the candidate under the lock to close the TOCTOU window between pre-check and mutation.
- When one source produces multiple candidates, source state isn't persisted until the last sibling is approved — unresolved siblings stay re-detectable on the next `compile --review`.

### Infrastructure

- Tests grew from 222 to 291 across all new features.

### Contributors

Thanks to **@ishan5ain** for #12 (split embedding endpoints for OpenAI-compatible providers) and **@sy2ruto** for reporting the multi-source citation lint bug (#10) — the parsing fix shipped here in PR #19.

## [0.2.0] - 2026-04-16

First major release since 0.1.1. Ships the complete initial roadmap plus an MCP server for AI agent integration.

### Added

- **MCP server** (`llmwiki serve`) exposes llmwiki's automated pipelines as Model Context Protocol tools so agents can ingest, compile, query, search, lint, and read pages programmatically. Ships with 7 tools and 5 read-only resources.
- **Semantic search** via embeddings — pre-filters the wiki index to the top 15 most similar pages before calling the selection LLM, with transparent fallback to full-index selection when no embeddings store exists.
- **Multi-provider support** — swap LLM backends via `LLMWIKI_PROVIDER=anthropic|openai|ollama|minimax`.
- **`llmwiki lint`** command with six rule-based checks (broken wikilinks, orphaned pages, missing summaries, duplicate concepts, empty pages, broken citations). No LLM calls, no API key required.
- **Paragraph-level source attribution** — compiled pages now include `^[filename.md]` citation markers pointing back to source files.
- **Obsidian integration** — LLM-extracted tags, deterministic aliases (slug, conjunction swap, abbreviation), and auto-generated `wiki/MOC.md` grouping concept pages by tag.
- **Anthropic provider enhancements** — `ANTHROPIC_AUTH_TOKEN` support, custom base URLs, and `~/.claude/settings.json` fallback for credentials and model.
- **MiniMax provider** via the OpenAI-compatible endpoint.
- GitHub Actions CI with Node 18/20/22 build+test matrix plus Fallow codebase health check (required for merges).

### Changed

- Command functions (`compile`, `query`, `ingest`) now expose structured-result variants (`compileAndReport()`, `generateAnswer()`, `ingestSource()`) alongside the existing CLI-facing versions. The CLI experience is unchanged.
- `runCompilePipeline` decomposed into focused phase helpers to bring function complexity under Fallow's thresholds.

### Infrastructure

- Tests grew from 91 to 211 across all new features.
- Fallow codebase health analyzer required in CI (no dead code, no duplication, no complexity threshold violations).

### Contributors

Thanks to @FrankMa1, @PipDscvr, @goforu, and @socraticblock for their contributions.

## [0.1.1] - 2026-04-07

### Fixed

- Flaky CLI test timeout.

## [0.1.0] - 2026-04-05

Initial release.

### Added

- `llmwiki ingest` — fetch a URL or copy a local file into `sources/`.
- `llmwiki compile` — incremental two-phase compilation (extract concepts, then generate pages). Hash-based change detection skips unchanged sources.
- `llmwiki query` — two-step LLM-powered Q&A (index-based page selection, then streaming answer). `--save` flag writes answers as wiki pages.
- `llmwiki watch` — auto-recompile on source changes.
- Atomic writes, lock-protected compilation, orphan marking for deleted sources.
- `[[wikilink]]` resolution and auto-generated `wiki/index.md`.

[1.8.0]: https://github.com/atomicstrata/llm-wiki-compiler/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/atomicstrata/llm-wiki-compiler/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/atomicstrata/llm-wiki-compiler/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/atomicstrata/llm-wiki-compiler/compare/v1.4.2...v1.5.0
[1.5.0-rc.1]: https://github.com/atomicstrata/llm-wiki-compiler/compare/v1.4.2...v1.5.0-rc.1
[1.4.2]: https://github.com/atomicstrata/llm-wiki-compiler/compare/v1.4.1...v1.4.2
[1.4.1]: https://github.com/atomicstrata/llm-wiki-compiler/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/atomicstrata/llm-wiki-compiler/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/atomicstrata/llm-wiki-compiler/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/atomicstrata/llm-wiki-compiler/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/atomicstrata/llm-wiki-compiler/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/atomicstrata/llm-wiki-compiler/compare/v0.11.0...v1.0.0
[0.2.0]: https://github.com/atomicmemory/llm-wiki-compiler/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/atomicmemory/llm-wiki-compiler/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/atomicmemory/llm-wiki-compiler/releases/tag/v0.1.0
