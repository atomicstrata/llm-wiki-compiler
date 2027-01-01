/**
 * @file test/fixtures/split-model-project.ts
 * @description A one-source project with a dedicated extraction endpoint and a
 * writing endpoint, each its own recording server, and embeddings off. The
 * caller restores the environment (`restoreEnv`) after `close`.
 */
import { rm } from "node:fs/promises";
import { makeCompileProjectRoot, type CompileProjectOptions } from "./compile-project.js";
import { recordingServer, type RecordingServer } from "./split-model-server.js";
import { stubEnv } from "../stubs.js";

/** A project whose two model roles are both recorded. */
export interface SplitModelProject {
  root: string;
  extract: RecordingServer;
  writer: RecordingServer;
  close(): Promise<void>;
}

/** Seed the project, start both servers and point each role at its own. */
export async function splitModelProject(options: CompileProjectOptions): Promise<SplitModelProject> {
  const root = await makeCompileProjectRoot(options);
  const [extract, writer] = await Promise.all([recordingServer(), recordingServer()]);
  const settings: Record<string, string> = {
    LLMWIKI_PROVIDER: "openai", LLMWIKI_MODEL: "writer-model", OPENAI_API_KEY: "writer-key", OPENAI_BASE_URL: writer.baseURL,
    LLMWIKI_EXTRACTION_MODEL: "extract-model-v1", LLMWIKI_EXTRACTION_BASE_URL: extract.baseURL, LLMWIKI_EXTRACTION_API_KEY: "extract-key",
    LLMWIKI_EMBEDDINGS: "off",
  };
  for (const [name, value] of Object.entries(settings)) stubEnv(name, value);
  const close = async (): Promise<void> => {
    await Promise.all([extract.close(), writer.close(), rm(root, { recursive: true, force: true })]);
  };
  return { root, extract, writer, close };
}
