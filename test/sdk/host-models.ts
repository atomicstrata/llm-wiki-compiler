/**
 * @file Host-supplied compiler models for SDK tests: every source yields one
 * shared concept and one of its own, page text repeats the sources it was
 * written from, and each call is recorded where a host would pay for it.
 */
import { access, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { initWiki, runCompilerOperation, type CompilerOperationModels, type Wiki } from "../../src/index.js";

/** The names a test source may carry; its text says `<name> evidence`. */
export const SOURCE_NAMES = ["Alpha", "Beta", "Gamma"] as const;

/** The text of the source called `name`. */
export const evidenceOf = (name: string): string => `${name} evidence about the shared subject. `.repeat(4);

/** Which sources a prompt carries. */
const namesIn = (text: string): string[] => SOURCE_NAMES.filter((name) => text.includes(`${name} evidence`));

/** Models that record the purpose of each chat call in `purposes`. */
export function hostModels(purposes: string[]): CompilerOperationModels {
  return {
    chat: { provider: "host", model: "writer" },
    embedding: { provider: "host", model: "vectors", dimensions: 2, fingerprint: "a".repeat(64) },
    embeddingBatchSize: 4,
    complete: async (request) => {
      purposes.push(request.purpose);
      const text = JSON.stringify(request);
      if (request.purpose !== "compile.extract-concepts") return `This page has ${namesIn(text).map((name) => `${name} evidence`).join(" and ")}.`;
      const own = namesIn(text.split("--- SOURCE DOCUMENT ---").pop()!)[0]!;
      return JSON.stringify({ withdrawn_slugs: [], concepts: ["Shared", own].map((concept) => ({ concept, summary: "A fixture.", is_new: true })) });
    },
    embed: async ({ inputs }) => inputs.map(() => [1, 0]),
  };
}

/** Compile the project at `root` with {@link hostModels} and return the purposes of its chat calls. */
export async function compileCounting(root: string): Promise<string[]> {
  const purposes: string[] = [];
  await runCompilerOperation({ kind: "compile", root, models: hostModels(purposes) });
  return purposes;
}

/** A new project, in a temporary folder named after `purpose`, with every test source ingested and compiled. */
export async function compiledProject(purpose: string): Promise<{ root: string; wiki: Wiki }> {
  const root = await mkdtemp(path.join(tmpdir(), `llm-wiki-compiler-${purpose}-`));
  const wiki = await initWiki({ root });
  for (const title of SOURCE_NAMES) await wiki.ingestText({ title, text: evidenceOf(title) });
  await compileCounting(root);
  return { root, wiki };
}

/** Whether `file` is in the project at `root`. */
export const fileExists = (root: string, file: string): Promise<boolean> => access(path.join(root, file)).then(() => true, () => false);
