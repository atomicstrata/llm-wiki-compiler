/**
 * Calls the Python Memrank bridge that evaluates and grades recorded answers.
 *
 * Grading is not reimplemented here. The bridge (`memrank_bridge.py`) runs the
 * published `memrank` package's evaluation service, step driver and
 * deterministic grader in process, offline. This module only serializes the
 * request, runs the interpreter, and validates the reply. A missing or wrong
 * interpreter is an error, never a silent fallback.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AnswerGrade, Arm } from "./types.js";

const BRIDGE_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "memrank_bridge.py");
/** The only Memrank release this benchmark has been exercised against. */
const MEMRANK_VERSION = "0.6.3";

export interface BridgeRow { caseId: string; question: string; gold: string; rubric?: string[]; answer: string | null }

export interface MemrankReceipt {
  memrankVersion: string;
  memrankModule: string;
  python: string;
  path: string;
  grader: string;
  /** The throwaway directory Memrank worked in (removed after the run). */
  workspace: string;
  /** True if a variable the child should not receive (the test's canary) was visible to Memrank. */
  environmentLeaked: boolean;
  runs: Record<string, Record<string, number | string>>;
}

export interface BridgeResult {
  /** arm -> caseId -> grade, or null when no answer was recorded for that case. */
  grades: Record<string, Record<string, AnswerGrade | null>>;
  receipt: MemrankReceipt;
}

interface RawGrade { answer: string; score: number; passed: boolean; rationale: string; grader: string }

/**
 * Everything but PATH and the caller's designated TMPDIR is scrubbed, so no
 * credential or config reaches Memrank, while its temporary workspace stays in
 * the directory the caller chose instead of the system temp.
 */
function childEnv(): Record<string, string> {
  const env: Record<string, string> = { PATH: process.env.PATH ?? "" };
  if (process.env.TMPDIR) env.TMPDIR = process.env.TMPDIR;
  return env;
}

function runPython(python: string, input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(python, ["-I", BRIDGE_SCRIPT], { stdio: ["pipe", "pipe", "pipe"], env: childEnv() });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`memrank bridge exited ${code}: ${err.trim()}`))));
    child.stdin.end(input);
  });
}

/** Evaluate and grade every arm's recorded answers through Memrank. */
export async function gradeWithMemrank(python: string, arms: Partial<Record<Arm, BridgeRow[]>>): Promise<BridgeResult> {
  const reply = JSON.parse(await runPython(python, JSON.stringify({ arms })));
  const receipt = reply.receipt as MemrankReceipt;
  if (receipt.memrankVersion !== MEMRANK_VERSION) {
    throw new Error(`memrank ${receipt.memrankVersion} is installed; this benchmark is pinned to ${MEMRANK_VERSION}`);
  }
  const grades: BridgeResult["grades"] = {};
  for (const [arm, cases] of Object.entries(reply.arms as Record<string, Record<string, RawGrade | null>>)) {
    grades[arm] = Object.fromEntries(Object.entries(cases).map(([id, g]) => [id, g && {
      text: g.answer, score: g.score, passed: g.passed, grader: g.grader, rationale: g.rationale,
    }]));
  }
  return { grades, receipt };
}
