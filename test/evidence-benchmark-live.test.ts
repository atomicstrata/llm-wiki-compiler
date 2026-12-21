/**
 * End-to-end tests for the live held-out driver (scripts/evidence-benchmark/live*.ts).
 *
 * They pin the exact-context boundary (the harness scores the contexts the model
 * was shown even when the project changes after a call), that the compiled
 * project is only read and a prior run is never overwritten, that inputs are
 * validated before any call, that a whole-document prompt that cannot fit or a
 * cut-off reply is recorded unknown, and that usage and attempts are reported
 * separately. Fetch is stubbed; no model is called. Pure helpers and the client
 * are in evidence-benchmark-live-units.test.ts; offline arms in
 * evidence-benchmark.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { appendFile, cp, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildArmContext, loadCorpus } from "../scripts/evidence-benchmark/arms.js";
import { fillTemplate, renderContext } from "../scripts/evidence-benchmark/live-context.js";
import { claimOutput, parseLiveArgs } from "../scripts/evidence-benchmark/live-setup.js";
import type { LiveOptions } from "../scripts/evidence-benchmark/live-setup.js";
import { runLive } from "../scripts/evidence-benchmark/live.js";
import type { BenchmarkReport } from "../scripts/evidence-benchmark/run.js";
import { allocateOwnedScratch, type OwnedScratch } from "./fixtures/owned-scratch.js";

const FIXTURE = path.join(import.meta.dir, "..", "scripts", "evidence-benchmark", "fixtures", "synthetic-v1");
const MANIFEST = {
  model: { answerAndCompile: "stub-model", answerParameters: { temperature: 0, reasoning_effort: "", max_completion_tokens: 50 } },
  context: { tokenBudgetCappedArms: 600, systemPrompt: "Answer from context.", userPrompt: "Context:\n{context}\n\nQuestion: {question}\nAnswer:" },
};
const originalFetch = globalThis.fetch;
let scratch = "";
let ownedScratch: OwnedScratch | undefined;

beforeEach(async () => {
  // Reset first: a failed allocation must leave no handle, never the previous test's directory.
  ownedScratch = undefined;
  scratch = "";
  ownedScratch = await allocateOwnedScratch("llm-wiki-compiler-live-test-");
  scratch = ownedScratch.dir;
  process.env.OPENAI_BASE_URL = "http://stub/v1";
  process.env.OPENAI_API_KEY = "k";
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  const owned = ownedScratch;
  ownedScratch = undefined;
  scratch = "";
  await owned?.remove();
});

function stubReply(content: unknown, usage?: unknown): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }], usage }));
}

/** Project copy, frozen dir and a not-yet-existing output dir for one run. */
async function setup(name: string) {
  const project = path.join(scratch, `${name}-project`);
  const frozen = path.join(scratch, `${name}-frozen`);
  await cp(FIXTURE, project, { recursive: true });
  await cp(FIXTURE, frozen, { recursive: true, filter: (src) => !/(wiki|sources|answers\.json)/.test(path.relative(FIXTURE, src)) });
  await writeFile(path.join(frozen, "manifest.json"), JSON.stringify(MANIFEST));
  await writeFile(path.join(frozen, "extra-required-spans.json"), JSON.stringify({ requiredSpans: {} }));
  const options: LiveOptions = { project, frozen, out: path.join(scratch, `${name}-out`), python: null, wholeDocument: false, contextLimitTokens: null, timeoutMs: 5000 };
  return options;
}

async function treeDigest(dir: string): Promise<string> {
  const hash = createHash("sha256");
  for (const entry of (await readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).sort((a, b) => (a.parentPath + a.name).localeCompare(b.parentPath + b.name))) {
    hash.update(entry.parentPath + entry.name).update(await readFile(path.join(entry.parentPath, entry.name)));
  }
  return hash.digest("hex");
}

const readReport = async (out: string): Promise<BenchmarkReport> => JSON.parse(await readFile(path.join(out, "report.json"), "utf-8"));
const stages = (report: BenchmarkReport) => report.results.map((r) => [r.caseId, r.arm, r.compile, r.delivered, r.outcome]);

describe("exact-context boundary", () => {
  it("scores the contexts shown to the model even when the wiki changes after a call", async () => {
    const steady = await setup("steady");
    globalThis.fetch = (async () => stubReply("stub answer")) as unknown as typeof fetch;
    await runLive(steady);
    const mutated = await setup("mutated");
    const lastCall = JSON.parse(await readFile(path.join(FIXTURE, "benchmark.json"), "utf-8")).cases.length * 3;
    let calls = 0;
    // Remove the wiki during the final model call: every context was built before it, so only scoring could notice.
    globalThis.fetch = (async () => {
      if (++calls === lastCall) await rm(path.join(mutated.project, "wiki"), { recursive: true });
      return stubReply("stub answer");
    }) as unknown as typeof fetch;
    await runLive(mutated);
    const before = await readReport(steady.out);
    expect(stages(await readReport(mutated.out))).toEqual(stages(before));
    // The witness is not vacuous: rebuilding after the change really gives a different context.
    const rebuilt = await buildArmContext("wiki-plus-source", mutated.project, await loadCorpus(mutated.project), "Marlow operating margin", 600);
    expect(rebuilt.texts).toEqual([]);
    expect(before.results.some((r) => r.arm === "wiki-plus-source" && r.delivered === "present")).toBe(true);
  });

  it("binds each archived context, prompt hash and answer to one case and arm", async () => {
    const options = await setup("bind");
    globalThis.fetch = (async () => stubReply("stub answer")) as unknown as typeof fetch;
    await runLive(options);
    const journal = (await readFile(path.join(options.out, "journal.jsonl"), "utf-8")).trim().split("\n").map((l) => JSON.parse(l));
    for (const record of journal) {
      const stem = `${record.arm}--${record.caseId}`;
      const prompt = await readFile(path.join(options.out, "prompts", `${stem}.txt`), "utf-8");
      const context = JSON.parse(await readFile(path.join(options.out, "contexts", `${stem}.json`), "utf-8"));
      expect(createHash("sha256").update(prompt).digest("hex")).toBe(record.promptSha256);
      expect(createHash("sha256").update(renderContext(context)).digest("hex")).toBe(record.contextSha256);
      expect(prompt.startsWith(`SYSTEM:\n${MANIFEST.context.systemPrompt}`)).toBe(true);
    }
  });
});

describe("run hygiene", () => {
  it("only reads the compiled project and refuses to overwrite a prior run", async () => {
    const options = await setup("hygiene");
    const before = await treeDigest(options.project);
    globalThis.fetch = (async () => stubReply("a")) as unknown as typeof fetch;
    await runLive(options);
    expect(await treeDigest(options.project)).toBe(before);
    await expect(runLive(options)).rejects.toThrow("already exists");
  });

  it("refuses an output inside the project and a bad endpoint before any call", async () => {
    const options = await setup("paths");
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return stubReply("a"); }) as unknown as typeof fetch;
    await expect(runLive({ ...options, out: path.join(options.project, "run") })).rejects.toThrow("inside or contain");
    process.env.OPENAI_BASE_URL = "not a url";
    await expect(runLive(options)).rejects.toThrow("OPENAI_BASE_URL");
    expect(calls).toBe(0);
  });

  it("keeps journaled records and a failure note when scoring fails after the calls", async () => {
    const options = await setup("failure");
    globalThis.fetch = (async () => stubReply("a")) as unknown as typeof fetch;
    await runLive({ ...options, python: "/nonexistent/python" }).catch(() => undefined);
    expect((await readFile(path.join(options.out, "journal.jsonl"), "utf-8")).trim().split("\n").length).toBeGreaterThan(0);
    expect(JSON.parse(await readFile(path.join(options.out, "failure.json"), "utf-8")).recordsJournaled).toBeGreaterThan(0);
  });

  it("records a whole-document prompt that cannot fit as unknown without calling the model", async () => {
    const options = await setup("whole");
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return stubReply("a"); }) as unknown as typeof fetch;
    await runLive({ ...options, wholeDocument: true, contextLimitTokens: 100 });
    const journal = (await readFile(path.join(options.out, "journal.jsonl"), "utf-8")).trim().split("\n").map((l) => JSON.parse(l));
    const whole = journal.filter((r) => r.arm === "whole-document");
    expect(whole.length).toBeGreaterThan(0);
    expect(whole.every((r) => r.call.answer === null && r.call.attempts === 0 && r.call.error.includes("exceeds"))).toBe(true);
    expect(calls).toBe(journal.length - whole.length);
  });

  it("requires a context limit for whole-document and rejects bad flag values", () => {
    const base = ["--project", "p", "--frozen", "f", "--out", "o"];
    const env = { MEMRANK_PYTHON: "py" } as NodeJS.ProcessEnv;
    expect(() => parseLiveArgs([...base, "--whole-document"], env)).toThrow("--context-limit-tokens");
    expect(() => parseLiveArgs([...base, "--timeout-ms", "0"], env)).toThrow("positive integer");
    expect(parseLiveArgs([...base, "--whole-document", "--context-limit-tokens", "9000"], env).contextLimitTokens).toBe(9000);
  });
});

/** Rewrite the frozen benchmark's cases for one run. */
async function editFrozen(options: LiveOptions, edit: (cases: Array<Record<string, unknown>>) => void): Promise<void> {
  const file = path.join(options.frozen, "benchmark.json");
  const benchmark = JSON.parse(await readFile(file, "utf-8"));
  edit(benchmark.cases);
  await writeFile(file, JSON.stringify(benchmark));
}

const journalLines = async (out: string): Promise<string[]> => (await readFile(path.join(out, "journal.jsonl"), "utf-8")).trim().split("\n");

describe("review corrections: rendering and case ids", () => {
  it("fills placeholders in one pass so inserted text stays verbatim", () => {
    const filled = fillTemplate("C:{context}|Q:{question}", { context: "see {question}", question: "is {context} here?" });
    expect(filled).toBe("C:see {question}|Q:is {context} here?");
  });

  it("sends placeholder-looking source text to the model unchanged and binds the hash to it", async () => {
    const options = await setup("literal");
    await appendFile(path.join(options.project, "sources", "marlow-annual-report.md"), "\nMarlow operating margin literal {question} and {context} marker\n");
    globalThis.fetch = (async () => stubReply("a")) as unknown as typeof fetch;
    await runLive(options);
    const stem = "direct-source--margin-full-success";
    const prompt = await readFile(path.join(options.out, "prompts", `${stem}.txt`), "utf-8");
    expect(prompt).toContain("literal {question} and {context} marker");
    expect(prompt.match(/Question: What was the Marlow/g)).toHaveLength(1);
    const record = (await journalLines(options.out)).map((l) => JSON.parse(l)).find((r) => `${r.arm}--${r.caseId}` === stem);
    expect(createHash("sha256").update(prompt).digest("hex")).toBe(record.promptSha256);
  });

  it("rejects case ids that are unsafe or collide as file names before any call", async () => {
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return stubReply("a"); }) as unknown as typeof fetch;
    for (const [name, rename] of [["traversal", () => "../escape"], ["separator", () => "a/b"], ["upper", (_id: string, i: number) => (i === 0 ? "Same" : i === 1 ? "same" : `case-${i}`)]] as const) {
      const options = await setup(`ids-${name}`);
      await editFrozen(options, (cases) => cases.forEach((c, i) => { c.id = rename(String(c.id), i); }));
      await expect(runLive(options)).rejects.toThrow(/case id/);
    }
    expect(calls).toBe(0);
  });
});

describe("review corrections: output claim and aliases", () => {
  it("refuses an output reached through a symlink into the project or frozen inputs", async () => {
    const options = await setup("alias");
    await symlink(options.project, path.join(scratch, "alias-link-project"));
    await symlink(options.frozen, path.join(scratch, "alias-link-frozen"));
    globalThis.fetch = (async () => stubReply("a")) as unknown as typeof fetch;
    for (const link of ["alias-link-project", "alias-link-frozen"]) {
      await expect(runLive({ ...options, out: path.join(scratch, link, "run") })).rejects.toThrow("inside or contain");
    }
    expect(await readdir(options.project)).not.toContain("run");
    expect(await readdir(options.frozen)).not.toContain("run");
  });

  it("claims the output exclusively when two runs start together", async () => {
    const options = await setup("race");
    const total = JSON.parse(await readFile(path.join(FIXTURE, "benchmark.json"), "utf-8")).cases.length * 3;
    globalThis.fetch = (async () => stubReply("a")) as unknown as typeof fetch;
    const settled = await Promise.allSettled([runLive(options), runLive(options)]);
    expect(settled.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(String((settled.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toContain("already exists");
    expect(await journalLines(options.out)).toHaveLength(total);
  });

  it("lets exactly one of many simultaneous claims create the directory", async () => {
    const out = path.join(scratch, "claimed");
    const results = await Promise.allSettled(Array.from({ length: 16 }, () => claimOutput(out, [])));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected").every((r) => String((r as PromiseRejectedResult).reason).includes("already exists"))).toBe(true);
  });

  it("leaves an existing destination untouched", async () => {
    const options = await setup("existing");
    await mkdir(options.out);
    await writeFile(path.join(options.out, "keep.txt"), "prior run");
    globalThis.fetch = (async () => stubReply("a")) as unknown as typeof fetch;
    await expect(runLive(options)).rejects.toThrow("already exists");
    expect(await readdir(options.out)).toEqual(["keep.txt"]);
    expect(await readFile(path.join(options.out, "keep.txt"), "utf-8")).toBe("prior run");
  });
});

describe("review corrections: validation before any call", () => {
  async function rejected(name: string, prepare: (o: LiveOptions) => Promise<void>, message: RegExp): Promise<void> {
    const options = await setup(name);
    await prepare(options);
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return stubReply("a"); }) as unknown as typeof fetch;
    await expect(runLive(options)).rejects.toThrow(message);
    expect(calls).toBe(0);
    expect(await readdir(scratch)).not.toContain(path.basename(options.out));
  }

  it("rejects a missing project and a project without sources", async () => {
    await rejected("noproject", (o) => rm(o.project, { recursive: true }), /--project .* does not exist/);
    await rejected("nosources", (o) => rm(path.join(o.project, "sources"), { recursive: true }), /no sources/);
  });

  it("rejects a gold span that does not hold its text", async () => {
    await rejected("gold", (o) => editFrozen(o, (cases) => { const c = cases.find((x) => x.evidence) as { evidence: { text: string } }; c.evidence.text = "text that is nowhere"; }), /evidence text|holds/);
  });

  it("rejects malformed required spans and unknown cases", async () => {
    const write = (o: LiveOptions, spans: unknown) => writeFile(path.join(o.frozen, "extra-required-spans.json"), JSON.stringify({ requiredSpans: spans }));
    const first = JSON.parse(await readFile(path.join(FIXTURE, "benchmark.json"), "utf-8")).cases[0].id;
    await rejected("span-line", (o) => write(o, { [first]: [{ file: "marlow-annual-report.md", text: "nowhere", start: 1, end: 1 }] }), /not found at/);
    await rejected("span-case", (o) => write(o, { nosuchcase: [] }), /unknown case/);
    await rejected("span-shape", (o) => write(o, { [first]: [{ file: "marlow-annual-report.md", text: "x", start: 0, end: 1 }] }), /malformed/);
  });

  it("fails on an unreadable or mismatching freeze file instead of skipping it", async () => {
    await rejected("sums-dir", (o) => mkdir(path.join(o.frozen, "FREEZE-SHA256SUMS.txt")), /unreadable/);
    await rejected("sums-bad", (o) => writeFile(path.join(o.frozen, "FREEZE-SHA256SUMS.txt"), "nonsense\n"), /malformed line/);
    const wrong = `${"0".repeat(64)}  frozen/manifest.json\n`;
    await rejected("sums-hash", (o) => writeFile(path.join(o.frozen, "FREEZE-SHA256SUMS.txt"), wrong.replace("frozen/", `${path.basename(o.frozen)}/`)), /does not list|differs/);
  });

  it("sends the pinned model, not model-like fields smuggled into the manifest parameters", async () => {
    const options = await setup("pinned");
    const manifest = { ...MANIFEST, model: { ...MANIFEST.model, answerParameters: { ...MANIFEST.model.answerParameters, model: "evil", timeoutMs: 1, stream: true } } };
    await writeFile(path.join(options.frozen, "manifest.json"), JSON.stringify(manifest));
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_u: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return stubReply("a"); }) as unknown as typeof fetch;
    await runLive(options);
    expect(bodies.length).toBeGreaterThan(0);
    expect(bodies.every((b) => b.model === "stub-model" && b.stream === false)).toBe(true);
  });
});

describe("review corrections 2: names, nested sources, wiki, usage", () => {
  it("refuses an output named like ..run inside the project (a child, not a parent escape)", async () => {
    const options = await setup("dotdot");
    globalThis.fetch = (async () => stubReply("a")) as unknown as typeof fetch;
    await expect(runLive({ ...options, out: path.join(options.project, "..run") })).rejects.toThrow("inside or contain");
    expect(await readdir(options.project)).not.toContain("..run");
    await runLive({ ...options, out: path.join(scratch, "dotdot-sibling-out") });
  });

  /** Write a freeze file listing the frozen inputs and every project source by its path under sources/. */
  async function writeSums(options: LiveOptions, mutate: (lines: string[]) => string[] = (l) => l): Promise<void> {
    const sha = async (file: string) => createHash("sha256").update(await readFile(file)).digest("hex");
    const frozenName = path.basename(options.frozen);
    const lines = [];
    for (const name of ["manifest.json", "benchmark.json", "extra-required-spans.json"]) lines.push(`${await sha(path.join(options.frozen, name))}  ${frozenName}/${name}`);
    const sources = (await readdir(path.join(options.project, "sources"), { recursive: true, withFileTypes: true })).filter((e) => e.isFile());
    for (const e of sources) {
      const file = path.join(e.parentPath, e.name);
      lines.push(`${await sha(file)}  corpus/sources/${path.relative(path.join(options.project, "sources"), file).split(path.sep).join("/")}`);
    }
    await writeFile(path.join(options.frozen, "FREEZE-SHA256SUMS.txt"), `${mutate(lines).join("\n")}\n`);
  }

  it("verifies nested sources by their path under sources/, not their basename", async () => {
    const options = await setup("nested");
    await mkdir(path.join(options.project, "sources", "deep", "dir"), { recursive: true });
    await writeFile(path.join(options.project, "sources", "deep", "dir", "extra.md"), "nested source\n");
    await writeSums(options);
    globalThis.fetch = (async () => stubReply("a")) as unknown as typeof fetch;
    await runLive(options);
    expect(JSON.parse(await readFile(path.join(options.out, "receipt.json"), "utf-8")).driverChecks.join(" ")).toContain("verified 4 project sources");
    const tampered = await setup("nested-tampered");
    await mkdir(path.join(tampered.project, "sources", "deep"), { recursive: true });
    await writeFile(path.join(tampered.project, "sources", "deep", "extra.md"), "nested source\n");
    await writeSums(tampered);
    await writeFile(path.join(tampered.project, "sources", "deep", "extra.md"), "changed\n");
    await expect(runLive(tampered)).rejects.toThrow(path.join("deep", "extra.md")); // the corpus key is native by design (sourceHashesFrom)
  });

  it("rejects a freeze file that lists one path twice", async () => {
    const options = await setup("dupsum");
    await writeSums(options, (lines) => [...lines, lines[lines.length - 1]]);
    await expect(runLive(options)).rejects.toThrow("more than once");
  });

  it("leaves cut-off answers unknown end to end: no answer row is recorded or graded", async () => {
    const options = await setup("cutoff");
    globalThis.fetch = (async () => new Response(JSON.stringify({ choices: [{ message: { content: "part" }, finish_reason: "length" }] }))) as unknown as typeof fetch;
    await runLive(options);
    expect(JSON.parse(await readFile(path.join(options.out, "answers.json"), "utf-8")).answers).toEqual([]);
    expect((await journalLines(options.out)).every((l) => JSON.parse(l).call.error === "truncated (finish_reason=length)")).toBe(true);
  });

  it("refuses a project with sources but no compiled wiki pages, before any call", async () => {
    const options = await setup("nowiki");
    await rm(path.join(options.project, "wiki"), { recursive: true });
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return stubReply("a"); }) as unknown as typeof fetch;
    await expect(runLive(options)).rejects.toThrow("no compiled wiki pages");
    expect(calls).toBe(0);
    expect(await readdir(scratch)).not.toContain("nowiki-out");
  });

  it("reports records and HTTP attempts separately and flags token totals that exclude retried attempts", async () => {
    const options = await setup("retry");
    let first = true;
    globalThis.fetch = (async () => {
      if (first) { first = false; return new Response("busy", { status: 503 }); }
      return stubReply("a", { prompt_tokens: 5, completion_tokens: 1 });
    }) as unknown as typeof fetch;
    await runLive(options);
    const summary = JSON.parse(await readFile(path.join(options.out, "summary.json"), "utf-8"));
    const wikiOnly = summary["wiki-only"];
    expect(wikiOnly.httpAttempts).toBe(wikiOnly.answerRecords + 1);
    expect(wikiOnly).toMatchObject({ retriedCalls: 1, tokenTotalsComplete: false, tokenTotalsScope: "final attempt of each record only" });
    expect(summary["direct-source"]).toMatchObject({ retriedCalls: 0, tokenTotalsComplete: true, httpAttempts: summary["direct-source"].answerRecords });
  });
});
