/**
 * @file src/sources/originals-record.ts
 * @description The record of which files in a source's `originals/` folder were
 * made by ingest.
 *
 * A matching name and digest does not prove who made a file: a user may keep
 * their own file there under its digest. Removal deletes only files named here.
 * A name is recorded only after ingest has created its copy, so an interrupted
 * ingest can leave a copy that removal keeps, but never a name that would let
 * removal delete a file someone else puts there later.
 */

import path from "node:path";
import { atomicWrite } from "../utils/atomic-write.js";
import { unlinkConfinedLeafDurable } from "../utils/confined-delete.js";
import { readConfinedLeaf } from "../utils/confined-read.js";

/** The record's file name inside a source's folder. */
export const KEPT_RECORD = ".llmwiki-kept.json";
/** Readable only by the owner, like the copies. */
export const PRIVATE_FILE_MODE = 0o600;
const RECORD_VERSION = 1;
/** Bounds the read of a damaged record; room for over 100,000 versions. */
const MAX_RECORD_BYTES = 16 * 1024 * 1024;

/** The recorded names, or undefined when `text` is not a record. */
function parseNames(text: string): string[] | undefined {
  try {
    const { version, names } = JSON.parse(text) as { version?: unknown; names?: unknown };
    const isRecord = version === RECORD_VERSION && Array.isArray(names) && names.every((name) => typeof name === "string");
    return isRecord ? names as string[] : undefined;
  } catch {
    return undefined;
  }
}

/** The names ingest recorded in `folder`. @throws When there is a record that cannot be read. */
export async function readKeptNames(root: string, folder: string): Promise<string[]> {
  const read = await readConfinedLeaf(root, path.join(folder, KEPT_RECORD), folder, MAX_RECORD_BYTES);
  if (read.kind === "absent") return [];
  const names = read.kind === "ok" ? parseNames(read.body) : undefined;
  if (names) return names;
  const shown = path.relative(root, path.join(folder, KEPT_RECORD)).split(path.sep).join("/");
  throw new Error(`${shown} is damaged, so ingest cannot tell which files there it made. Delete the ones you do not need, then that record, and try again.`);
}

/** Record one more name. */
export async function addKeptName(root: string, folder: string, names: readonly string[], name: string): Promise<void> {
  const text = `${JSON.stringify({ version: RECORD_VERSION, names: [...names, name] }, null, 2)}\n`;
  await atomicWrite(path.join(folder, KEPT_RECORD), text, { confineRoot: root, exactParent: true, mode: PRIVATE_FILE_MODE });
}

/** Remove the record; does nothing when there is none. */
export async function removeKeptRecord(root: string, folder: string): Promise<void> {
  await unlinkConfinedLeafDurable(root, path.join(folder, KEPT_RECORD), folder);
}
