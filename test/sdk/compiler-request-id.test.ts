/**
 * @file The ids of a compile's model requests. The fixed examples must never
 * change under one contract version, because hosts keep answers under them.
 */
import { describe, expect, it } from "bun:test";
import { COMPILER_STEP_CONTRACT, compilerRequestId, type CompilerRequest } from "../../src/sdk/compiler-request-id.js";

type Chat = Extract<CompilerRequest, { kind: "chat" }>;
type Embedding = Extract<CompilerRequest, { kind: "embedding" }>;

const SETTINGS = "tokens=4096";
const CHAT: Chat = {
  kind: "chat", attempt: 1, model: { provider: "host", model: "reader" },
  call: {
    purpose: "compile.extract-concepts", system: "Read this: é漢\n\"text\"", messages: [{ role: "user", content: "Go on." }],
    tool: { name: "extract", description: "Gives concepts.", input_schema: { type: "object", properties: { b: { type: "string" }, a: { type: "number" } } } },
  },
};
const EMBEDDING: Embedding = {
  kind: "embedding", model: { provider: "host", model: "vectors", dimensions: 2, fingerprint: "a".repeat(64) },
  call: { purpose: "compile.embed-documents", inputs: ["one", "two"] },
};
const idOf = (request: CompilerRequest, settings = SETTINGS): string => compilerRequestId(request, settings);

describe("the id of a request", () => {
  it("is the same in every version with this contract", () => {
    expect(COMPILER_STEP_CONTRACT).toBe(1);
    expect(idOf(CHAT)).toBe("155f560bed852b8f102aacc677c4d60415bc38d1fd74dd85c551b698bdbaf1f2");
    expect(idOf(EMBEDDING)).toBe("bc93e8ceb79a5689222a2ac33d33f6d72c5c80f3c7ab9915a8b59023a3811452");
  });

  it("is the one the guide shows", () => {
    const call = { purpose: "compile.generate-page", system: "Write.", messages: [{ role: "user", content: "Go on." }] } as const;
    expect(idOf({ kind: "chat", attempt: 1, model: { provider: "host", model: "writer" }, call })).toBe("c1149eaf8b347a1decabd5eda480b1309dd516b707ed3aa4af3f869a358d1d27");
  });

  it("does not depend on the order of fields, on absent ones, or on what a host adds", () => {
    const { purpose, system, messages, tool } = CHAT.call;
    expect(idOf({ ...CHAT, call: { tool, messages, system, purpose } })).toBe(idOf(CHAT));
    expect(idOf({ ...CHAT, call: { ...CHAT.call, tool: undefined } })).toBe(idOf({ ...CHAT, call: { purpose, system, messages } }));
    expect(idOf({ ...CHAT, call: Object.assign({ id: "x" }, CHAT.call) })).toBe(idOf(CHAT));
  });

  it("changes with everything that shapes the answer", () => {
    const chat = (call: Partial<Chat["call"]>): CompilerRequest => ({ ...CHAT, call: { ...CHAT.call, ...call } });
    const vectors = (model: Partial<Embedding["model"]>): CompilerRequest => ({ ...EMBEDDING, model: { ...EMBEDDING.model, ...model } });
    const others = [
      idOf(CHAT, "tokens=8192"), idOf({ ...CHAT, attempt: 2 }), idOf({ ...CHAT, model: { provider: "host", model: "writer" } }),
      idOf({ ...CHAT, model: { provider: "other", model: "reader" } }), idOf(chat({ purpose: "compile.generate-page" })), idOf(chat({ system: "Read" })),
      idOf(chat({ messages: [{ role: "assistant", content: "Go on." }] })), idOf(chat({ messages: [{ role: "user", content: "Go on" }] })), idOf(chat({ tool: undefined })),
      idOf(EMBEDDING, "tokens=8192"), idOf(vectors({ provider: "other" })), idOf(vectors({ model: "other" })), idOf(vectors({ dimensions: 3 })),
      idOf(vectors({ fingerprint: "b".repeat(64) })), idOf({ ...EMBEDDING, call: { ...EMBEDDING.call, inputs: ["two", "one"] } }),
      idOf({ ...EMBEDDING, call: { ...EMBEDDING.call, inputs: ["onetwo"] } }),
    ];
    expect(new Set([idOf(CHAT), idOf(EMBEDDING), ...others]).size).toBe(others.length + 2);
  });
});
