/**
 * @file The id of one model request of a compile in steps: a hash of all that
 * shapes the answer. A saved answer is found by it, so an answer can never be
 * used for a request it was not given to.
 */
import { createHash } from "node:crypto";
import type { CompilerChatCall, CompilerEmbeddingCall, CompilerModelIdentity } from "./compiler-operation-types.js";

/** The version of the ids. An existing id changes only together with it. */
export const COMPILER_STEP_CONTRACT = 1;

/** One request, with the model it goes to. */
export type CompilerRequest =
  | {
      readonly kind: "chat";
      readonly call: CompilerChatCall;
      readonly model: CompilerModelIdentity;
      /** 1, or 2 when a section is asked for again after an unusable answer. */
      readonly attempt: number;
    }
  | {
      readonly kind: "embedding";
      readonly call: CompilerEmbeddingCall;
      readonly model: CompilerModelIdentity & { readonly dimensions: number; readonly fingerprint: string };
    };

/** JSON with sorted keys and without absent fields, so equal values always give equal text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  const fields = Object.entries(value).filter(([, field]) => field !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${fields.map(([name, field]) => `${JSON.stringify(name)}:${canonicalJson(field)}`).join(",")}}`;
}

/** The parts of a request its id is made of; fields a host adds to it are left out. */
function idParts(request: CompilerRequest): object {
  const { provider, model } = request.model;
  if (request.kind === "embedding") {
    const { purpose, inputs } = request.call;
    return { kind: request.kind, purpose, provider, model, dimensions: request.model.dimensions, fingerprint: request.model.fingerprint, inputs };
  }
  const { purpose, system, messages, tool } = request.call;
  return { kind: request.kind, purpose, provider, model, system, messages, tool, attempt: request.attempt };
}

/**
 * The id of a request: 64 lowercase hexadecimal characters. It depends on the
 * arguments alone.
 *
 * @param request - The request and the model it goes to.
 * @param modelSettings - The host's label for what shapes an answer and is not in the request.
 */
export function compilerRequestId(request: CompilerRequest, modelSettings: string): string {
  const parts = { contract: COMPILER_STEP_CONTRACT, modelSettings, ...idParts(request) };
  return createHash("sha256").update(canonicalJson(parts), "utf8").digest("hex");
}
