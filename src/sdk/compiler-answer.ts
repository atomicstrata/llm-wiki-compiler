/**
 * @file The check of a saved model answer before a compile in steps uses it. A
 * host can run the same check before it saves an answer. Two things only the
 * host knows: that the model called the tool it was given, because the compiler
 * gets the tool's input as text, and that vectors are in the order of the inputs.
 */
import { parseConceptExtraction } from "../compiler/prompts.js";
import { assertEveryVectorValid } from "../utils/embeddings-validate.js";
import { slugify } from "../utils/markdown.js";
import type { ExtractedConcept } from "../utils/types.js";
import type { CompilerRequest } from "./compiler-request-id.js";

/** Why an answer cannot be used. */
export type CompilerAnswerProblem =
  /** No text, or a page of which nothing is left once references to lines that do not exist are taken out. */
  | "empty_text"
  /** Not a JSON object with a list of concepts that each have every field in the right type. */
  | "invalid_concepts"
  /** Well-formed, but not an answer for this source: no concept at all, an earlier one left undecided, or more than the limit. */
  | "unusable_concepts"
  /** Not one vector in the configured width for each input, or a number in it that is not finite in 32 bits. */
  | "invalid_vectors";

/** An answer the host has to replace. */
export interface CompilerUnusableAnswer {
  /** The id of its request. */
  readonly id: string;
  readonly reason: CompilerAnswerProblem;
}

/** Whether a page can be made from a concept: its name gives a file name, and its tags are text. */
const isUsableConcept = ({ concept, tags = [] }: ExtractedConcept): boolean =>
  slugify(concept) !== "" && tags.every((tag: unknown) => typeof tag === "string");

/** Whether `answer` is one valid vector for each of `inputs`. */
function areVectors(answer: unknown, inputs: number, dimensions: number): boolean {
  if (!Array.isArray(answer) || answer.length !== inputs) return false;
  try {
    assertEveryVectorValid(answer, dimensions);
    // The binary file holds 32-bit numbers, and by then nobody knows which answer a vector came from.
    return answer.every((vector) => vector.every((value) => Number.isFinite(Math.fround(value))));
  } catch {
    // The only thing that check throws is what is wrong with a vector.
    return false;
  }
}

/**
 * Say why `answer` does not fit `request`, or nothing when it does. An answer
 * that fits can still turn out as `unusable_concepts` in the compile, which
 * knows what the source had before.
 */
export function checkCompilerAnswer(request: CompilerRequest, answer: unknown): CompilerAnswerProblem | undefined {
  if (request.kind === "embedding") {
    return areVectors(answer, request.call.inputs.length, request.model.dimensions) ? undefined : "invalid_vectors";
  }
  if (typeof answer !== "string" || answer.trim() === "") return "empty_text";
  if (request.call.purpose !== "compile.extract-concepts") return undefined;
  return parseConceptExtraction(answer)?.every(isUsableConcept) ? undefined : "invalid_concepts";
}
