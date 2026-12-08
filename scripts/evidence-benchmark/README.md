# Evidence-survival benchmark

Reports where the evidence needed to answer a question was lost: when the wiki was compiled, when context was selected and budgeted, or when the answer was produced. It runs offline against a checked-in synthetic fixture. No model, network or embedding calls are made.

## Run it

Answers are evaluated and graded by the published [`memrank==0.6.3`](https://pypi.org/project/memrank/0.6.3/) package, used only for this benchmark (it is not a dependency of llmwiki). Install it in a throwaway virtual environment and point `MEMRANK_PYTHON` at it:

```sh
uv venv /path/to/memrank-venv
uv pip install --python /path/to/memrank-venv/bin/python "memrank==0.6.3"

MEMRANK_PYTHON=/path/to/memrank-venv/bin/python bun scripts/evidence-benchmark/run.ts          # text report
MEMRANK_PYTHON=... bun scripts/evidence-benchmark/run.ts --json                                 # rows, summaries, receipt
MEMRANK_PYTHON=... bun scripts/evidence-benchmark/run.ts --budget 400 --arms wiki-only,direct-source
bun scripts/evidence-benchmark/run.ts --no-memrank                                              # collection only; every answer unknown
MEMRANK_PYTHON=... bun test test/evidence-benchmark.test.ts                                     # Memrank-dependent tests skip without it
```

A fixture directory holds `benchmark.json`, `answers.json`, a compiled `wiki/` snapshot in the real page format (`^[file.md:4-5]` line citations) and its `sources/`.

## What runs where

- **TypeScript collector** (`arms.ts`, `evidence.ts`): builds each arm's real final context (the production `buildContextPack`, or the direct-source baseline) and measures compile visibility and context delivery. These evidence-specific metrics are not something Memrank measures.
- **Memrank** (`memrank_bridge.py`): for each arm it writes an evaluation file holding the frozen gold and the `exact` grader, creates a run with `memrank.service.engine.EvaluationService`, carries every step with `memrank.loop.stages.drive` (the agent replays the recorded answer string) and grades each answer with `memrank.loop.judge.RunGrading`. It runs in process, with `judge=False`, with no hosted connect, authentication, upload or judge model. The receipt records the Memrank version, module path, grader and per-arm run counts.
- The bridge uses Memrank's current in-process service path, not the deprecated `Evaluation`/`WordMatch` API.

## Inputs (`schemaVersion: 1`)

- `benchmark.json`: cases with `id`, `category`, `question`, `query`, `answerGold`, optional `answerRubric` and `evidence` (`text`, `locations[{file,start,end}]`, optional `alternatives`). `evidence: null` marks a case with no expected evidence, such as an unanswerable question. `query` is the keyword query given to retrieval, because the production lexical ranker requires every token to appear in a page.
- `answers.json`: raw answer strings per case and arm, with an `authored-synthetic` receipt. They are written by hand, not model output, and carry no scores. A case and arm with no row has an unknown answer: it is left out of the Memrank run and out of the answer metric.

## Arms

| Arm | Context |
| --- | --- |
| `wiki-only` | Production `buildContextPack` without source windows |
| `wiki-plus-source` | Production `buildContextPack` with `includeSources` |
| `direct-source` | Lexical baseline over 3-line windows of `sources/`, cut to the same token budget with the same estimator |

## Score semantics

Each case/arm gets three stage values: `present`, `absent`, `unknown` or `not_applicable`.

- **Compile visibility** (wiki arms): `present` when a wiki page holds the exact evidence text (`wiki-text`: text only, location unverified), or cites a line range of the expected file whose source bytes contain it within the lines shared with the expected location (`cited-span`). A paraphrase or a file-only citation does not count. `unknown` when nothing matched and an expected source file is not in the corpus.
- **Context delivered**: the exact evidence is in the final, post-budget context. Either verbatim text in a pack field (`wiki-text`, the weaker witness), or a source window of the expected file whose lines shared with the expected location contain the matching bytes (`source-window`). Matching is exact, case-sensitive and whitespace-normalized, so a footnote number such as `(3)` must be present, and the same text on a neighbouring line inside a wider window does not count.
- **Answer**: a Memrank deterministic grade of the recorded answer. Ordinary cases use the built-in `exact` grader against the frozen gold (1 or 0). A case with a frozen `answerRubric` (a short list of required phrases) uses Memrank's `Program` grader (`rubric_grader.py`): the score is the fraction of phrases found, so a two-phrase rubric gives 0, 0.5 or 1. No model judge is involved; a future independent judge would be reported as its own, separate measurement.

Outcome, first stage lost wins: `compile_miss`, `selection_miss`, `answer_miss` (evidence delivered, score below 1), `success`, or `unresolved` (a needed value is unknown). `unknown` and `not_applicable` values are counted under `excluded` (including `deliveryUnknown`) and left out of the denominator of the metric they affect; they are never scored as zero.

## Evidence strength and run identity

Each case with present evidence counts once per stage in `evidenceStrength`. It counts as `located` if any accepted variant matches source bytes inside the expected lines via a source window or cited span. Otherwise, a verbatim wiki text match counts as `textOnly`. The receipt carries `corpusDigest` and `inputsDigest` (questions, gold, evidence and raw answers). Evidence needs at least one location. The benchmark rejects spans past the end of a present source file and requires each variant with available sources to match at least one of its available locations. A missing source file can leave compile visibility unknown.

## Environment

The bridge checks the installed Memrank version before importing anything version-specific and refuses anything but 0.6.3. The Python child receives only `PATH` and the caller's `TMPDIR`, so credentials and config are scrubbed and Memrank's temporary workspace stays in the directory you chose.

## Budgets

Every arm is given the same requested token budget. Pack arms are trimmed by the production budgeter (its estimate can exceed the request by one token of digit drift); direct-source stops adding windows before the budget. The report prints each arm's largest estimate, so arms with very different actual context size are visible.

## Limitations

- The wiki pages are a fixed snapshot standing in for compiler output; compilation is not re-run.
- With embeddings off, the production pack's page text is a ±60-character snippet around the first query-token match, so `wiki-only` delivery on this fixture is limited to what that snippet carries. A run with an embedding store would add chunk text.
- Pack and direct-source token overheads differ even at the same budget, so budgets are comparable but not byte-identical.
- The fixture is small and synthetic. The authored answers demonstrate the report; they are not model results. Large corpora, page vision, external RAG adapters and live answer models need pinned, licensed inputs and are future work.

## Live held-out run (optional, calls a model)

`live.ts` answers the frozen cases with one pinned OpenAI-compatible model for `wiki-only`, `wiki-plus-source` and `direct-source`, then scores them with this same harness and Memrank. It never runs in the offline fixture path.

```sh
MEMRANK_PYTHON=/path/to/memrank-venv/bin/python OPENAI_BASE_URL=http://localhost:11434/v1 OPENAI_API_KEY=<key or any value for a local server> \
  bun scripts/evidence-benchmark/live.ts --project <compiled project: wiki/ + sources/> --frozen <dir: manifest.json, benchmark.json, extra-required-spans.json> \
  --out <new directory> [--timeout-ms 300000] [--whole-document --context-limit-tokens <model window>]
```

- The compiled project is only read. `--out` is claimed with a single non-recursive `mkdir` after the parent, project and frozen paths are resolved (so symlink aliases cannot place it inside an input); an existing destination is refused untouched, and of several simultaneous runs exactly one wins. Case ids must be file-name safe (`[A-Za-z0-9][A-Za-z0-9._-]*`, case-insensitively unique). It receives `prompts/` (system and user text sent, hashed in full), `contexts/` (the exact delivered context), `journal.jsonl` (one record per call, written as it completes), `answers.json`, `report.json`, `summary.json`, `receipt.json`, and `failure.json` if scoring fails after the calls.
- Scoring uses the captured contexts and the corpus read before the first call, so a project that changes mid-run cannot change what is graded.
- Before any call (and before `--out` is created) the driver validates the manifest fields it uses, the endpoint, flags and paths, the gold spans and every extra required span against the compiled project's sources, and rejects a missing project. The model request fields come only from the pinned model name, temperature, reasoning effort and completion limit in the manifest, never from other manifest keys. If `FREEZE-SHA256SUMS.txt` is in the frozen directory it verifies the three frozen files (hashing the same bytes it parses) and any listed `corpus/sources/` entries, and an unreadable or malformed sums file is an error; without it, `receipt.json` says the freeze was not verified. Nothing else in the manifest text is enforced (a failing gold span aborts the run rather than excluding the case).
- The project must contain compiled wiki pages as well as sources; a missing wiki is refused rather than becoming an empty wiki baseline.
- Calls have a finite timeout. A timeout, HTTP error, malformed or empty reply leaves the answer unknown (no row, excluded from the answer metric). Token usage the server did not report is `null`, and `summary.json` totals are `null` when any record in the arm lacks it. `summary.json` separates `answerRecords` (one per case) from `httpAttempts` (every request sent, retries included); token totals cover only each record's final attempt, so when `retriedCalls` > 0 they understate the spend and `tokenTotalsComplete` is false.
- `whole-document` is opt-in, needs `--context-limit-tokens`, and is uncapped by design (not a comparable-limit arm). A prompt whose estimate plus the completion allowance exceeds the limit is not sent and is unknown; a call whose reported prompt tokens leave no room is also made unknown.
- Extra required spans for synthesis cases are reported `located` (inside their own file and lines), `text-only` (only as pack text) or `missing`. The harness's own evidence score covers only each case's primary span.
- Limitations: one run per arm, token estimates for the whole-document guard are the harness's rough estimator, and the local reasoning/streaming behaviour of a given server is not probed.
