# Evidence-survival benchmark

Reports where the evidence needed to answer a question was lost: when the wiki was compiled, when context was selected and budgeted, or when the answer was produced. It runs offline against a checked-in synthetic fixture. No model, network or embedding calls are made.

## Run it

```sh
bun scripts/evidence-benchmark/run.ts                # text report
bun scripts/evidence-benchmark/run.ts --json         # full rows, summaries and receipt
bun scripts/evidence-benchmark/run.ts --budget 400   # smaller token budget (default 2000)
bun scripts/evidence-benchmark/run.ts --arms wiki-only,direct-source
bun scripts/evidence-benchmark/run.ts --dir <fixture> # another fixture directory
bun test test/evidence-benchmark.test.ts
```

A fixture directory holds `benchmark.json`, `answers.json`, a compiled `wiki/` snapshot in the real page format (`^[file.md:4-5]` line citations) and its `sources/`.

## Inputs (`schemaVersion: 1`)

- `benchmark.json`: cases with `id`, `category`, `question`, `query`, `answerGold` and `evidence` (`text`, `locations[{file,start,end}]`, optional `alternatives`). `evidence: null` marks a case with no expected evidence, such as an unanswerable question. `query` is the keyword query given to retrieval, because the production lexical ranker requires every token to appear in a page.
- `answers.json`: per case and arm `score` (0, 0.5 or 1) and `source` (`authored` or `judge`), plus a receipt (`authored-fixture` or `live`, model, rubric). A missing row is an unknown answer.

## Arms

| Arm | Context |
| --- | --- |
| `wiki-only` | Production `buildContextPack` without source windows |
| `wiki-plus-source` | Production `buildContextPack` with `includeSources` |
| `direct-source` | Lexical baseline over 3-line windows of `sources/`, cut to the same token budget with the same estimator |

## Score semantics

Each case/arm gets three stage values: `present`, `absent`, `unknown` or `not_applicable`.

- **Compile visibility** (wiki arms): `present` when a wiki page holds the exact evidence text, or cites a line range of the expected file whose source bytes contain it. A paraphrase or a file-only citation does not count. `unknown` when nothing matched and an expected source file is not in the corpus.
- **Context delivered**: the exact evidence is in the final, post-budget context. Either verbatim text in a pack field (`wiki-text`) or a source window with the same file, overlapping lines and matching bytes (`source-window`). Matching is exact, case-sensitive and whitespace-normalized, so a footnote number such as `(3)` must be present.
- **Answer**: the recorded 0, 0.5 or 1 grade.

Outcome, first stage lost wins: `compile_miss`, `selection_miss`, `answer_miss` (evidence delivered, score below 1), `success`, or `unresolved` (a needed value is unknown). `unknown` and `not_applicable` values are counted under `excluded` and left out of the denominator of the metric they affect; they are never scored as zero. Authored and judge answer means are reported separately and never blended.

## Limitations

- The wiki pages are a fixed snapshot standing in for compiler output; compilation is not re-run.
- With embeddings off, the production pack's page text is a ±60-character snippet around the first query-token match, so `wiki-only` delivery on this fixture is limited to what that snippet carries. A run with an embedding store would add chunk text.
- Pack and direct-source token overheads differ even at the same budget, so budgets are comparable but not byte-identical.
- The fixture is small and synthetic. Authored answer grades demonstrate the report; they are not model results. Large corpora, page vision, external RAG adapters and live answer models need pinned, licensed inputs and are future work.
