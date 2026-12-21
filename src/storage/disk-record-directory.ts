/**
 * @file src/storage/disk-record-directory.ts
 * @description Confined directory classification for a local project's record
 * directories (the review-candidate stores and the rule queue's). Moved
 * UNCHANGED from `src/compiler/candidate-store-paths.ts`, which re-exports
 * the binding function, the error class and the binding type, so each
 * importer, `instanceof` check and error name is what it was. The identity
 * type is exported here only; nothing imported it from the old module.
 *
 * Ordinary paths retain public in-root alias support. Explicit strict scans
 * require literal directories; both modes bind canonical paths and inodes and
 * reject escapes, broken links, non-directories and unavailable components.
 *
 * The names keep the word "candidate" because they are observable: the error's
 * `name` is matched by callers and tests. The mechanics know nothing about
 * candidates.
 */

import { lstat, realpath, stat } from "../utils/fs-metadata.js";
import type { BigIntStats } from "node:fs";
import path from "node:path";
import { isInsideDir } from "../utils/path-confine.js";
import { portableRealpath } from "../utils/portable-realpath.js";

/** Stable identity captured for one literal candidate directory. */
export interface CandidateDirectoryIdentity {
  readonly dev: number | bigint;
  readonly ino: number | bigint;
}

/** Retain the existing number representation only where conversion is lossless. */
export function exactIdentityPart(value: bigint): number | bigint {
  return value <= Number.MAX_SAFE_INTEGER && value >= 0n ? Number(value) : value;
}

/** Capture both components before Node can round a large file or directory ID. */
export function diskIdentity(info: BigIntStats): CandidateDirectoryIdentity {
  return { dev: exactIdentityPart(info.dev), ino: exactIdentityPart(info.ino) };
}

/** Canonical binding for one existing literal candidate directory. */
export interface CandidateDirectoryBinding {
  readonly dir: string;
  readonly realDir: string;
  readonly identity: CandidateDirectoryIdentity;
}

/** Typed refusal when a candidate namespace is not literal trusted authority. */
export class UnsafeCandidateDirError extends Error {
  constructor() {
    super("candidate store directory is unavailable");
    this.name = "UnsafeCandidateDirError";
  }
}

/** True only for a genuine lexical absence. */
function isAbsent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** Split and validate one project-relative owned namespace. */
function ownedSegments(root: string, dir: string): string[] {
  const lexicalRoot = path.resolve(root);
  const target = path.resolve(lexicalRoot, dir);
  const relative = path.relative(lexicalRoot, target);
  if (relative === "" || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new UnsafeCandidateDirError();
  }
  return relative.split(path.sep).filter(Boolean);
}

/** Read one component without following a symlink. */
async function inspectComponent(component: string): Promise<BigIntStats | null> {
  try {
    return await lstat(component, { bigint: true });
  } catch (error) {
    if (isAbsent(error)) return null;
    throw new UnsafeCandidateDirError();
  }
}

/** Build and freeze the final directory binding. */
function binding(
  dir: string,
  realDir: string,
  info: BigIntStats,
): CandidateDirectoryBinding {
  return Object.freeze({
    dir,
    realDir,
    identity: Object.freeze(diskIdentity(info)),
  });
}

/**
 * Bind a confined candidate directory, optionally requiring literal components.
 * Inspect each component with lstat before resolving aliases, so broken links
 * cannot collapse into apparent absence and outside-root targets are rejected.
 */
export async function captureCandidateDirectoryBinding(
  root: string,
  dir: string,
  requireLiteral = false,
): Promise<CandidateDirectoryBinding | null> {
  return (await captureCandidateDirectoryUnderRoot(root, dir, requireLiteral)).binding;
}

/** A directory binding together with the real root it was judged under. */
export interface RootedCandidateDirectoryBinding {
  readonly realRoot: string;
  readonly binding: CandidateDirectoryBinding | null;
}

/** {@link captureCandidateDirectoryBinding}, also answering the real root it resolved, so a caller confining a leaf below the directory need not resolve the root a second time. */
export async function captureCandidateDirectoryUnderRoot(
  root: string,
  dir: string,
  requireLiteral = false,
): Promise<RootedCandidateDirectoryBinding> {
  const segments = ownedSegments(root, dir);
  const realRoot = await realpath(root).catch(() => null);
  if (realRoot === null) throw new UnsafeCandidateDirError();
  return { realRoot, binding: await bindSegments(root, realRoot, segments, requireLiteral) };
}

async function bindSegments(
  root: string,
  realRoot: string,
  segments: readonly string[],
  requireLiteral: boolean,
): Promise<CandidateDirectoryBinding | null> {
  let lexical = path.resolve(root);
  let finalInfo: BigIntStats | null = null;
  let realDir = realRoot;
  for (let index = 0; index < segments.length; index += 1) {
    lexical = path.join(lexical, segments[index]!);
    finalInfo = await inspectComponent(lexical);
    if (finalInfo === null) return null;
    const isLast = index === segments.length - 1;
    if (finalInfo.isDirectory() && !isLast) {
      realDir = path.join(realDir, segments[index]!);
      continue;
    }
    const expected = path.join(realRoot, ...segments.slice(0, index + 1));
    const observed = await resolveComponent(lexical, realRoot, requireLiteral ? expected : undefined, finalInfo);
    if (finalInfo.isSymbolicLink()) finalInfo = await stat(observed, { bigint: true });
    if (!finalInfo.isDirectory()) throw new UnsafeCandidateDirError();
    realDir = observed;
  }
  if (finalInfo === null) throw new UnsafeCandidateDirError();
  return binding(lexical, realDir, finalInfo);
}

/** Resolve one observed component under the root, enforcing literal mode when requested. */
async function resolveComponent(lexical: string, realRoot: string, expected: string | undefined, info: BigIntStats): Promise<string> {
  if (expected !== undefined && info.isSymbolicLink()) throw new UnsafeCandidateDirError();
  const observed = await portableRealpath(lexical).catch(() => null);
  if (observed === null || !isInsideDir(observed, realRoot)) throw new UnsafeCandidateDirError();
  if (expected !== undefined && observed !== expected) throw new UnsafeCandidateDirError();
  return observed;
}
