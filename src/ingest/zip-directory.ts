/**
 * @file src/ingest/zip-directory.ts
 * @description A small, strict reader of a ZIP central directory and of single
 * entries, for files that are ZIP packages (such as .xlsx). It decides from the
 * archive alone, before any part is read, and refuses rather than guesses: a
 * missing or inconsistent end record (a truncated file), ZIP64, multi-disk archives,
 * encrypted entries, duplicate names (compared without case, as package part
 * names are), and a declared expanded total over the archive limit. Each
 * entry's own header must agree with the directory and no two entries may share
 * bytes, so two names can never lead to the same data.
 *
 * Entry data is bounds-checked against the file, inflated with an output cap so a bomb stops at the cap
 * instead of after it, and checked against its stored
 * size and checksum. Nothing here writes or extracts to disk.
 */

import { crc32, inflateRawSync } from "node:zlib";

/** The existing 100 MiB archive limit, applied to the declared expanded total. */
export const MAX_DECLARED_PACKAGE_BYTES = 100 * 1024 * 1024;

const END_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_RECORD_BYTES = 22;
const MAX_COMMENT_BYTES = 0xffff;
const CENTRAL_HEADER_BYTES = 46;
const LOCAL_HEADER_BYTES = 30;
const ZIP64_MARKER_32 = 0xffffffff;
const ZIP64_MARKER_16 = 0xffff;
const ZIP64_EXTRA_ID = 0x0001;
const ENCRYPTED_FLAG = 0x0001;
const STORED = 0;
const DEFLATED = 8;

/** A refusal with a reason a person can act on. Nothing has been written when it is thrown. */
export class PackageRefusal extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "PackageRefusal";
  }
}

/** One central-directory entry. */
export interface ZipEntryInfo {
  name: string;
  method: number;
  checksum: number;
  compressedSize: number;
  uncompressedSize: number;
  /** Where the entry's own header starts. */
  localOffset: number;
  /** Where its stored data starts, after that header. */
  dataOffset: number;
}

const damaged = (): PackageRefusal => new PackageRefusal("truncated or damaged ZIP (the end of the archive is missing or inconsistent)");

/** Position of the end-of-central-directory record, searching back over a possible comment. */
function findEndRecord(view: DataView): number {
  const lowest = Math.max(0, view.byteLength - END_RECORD_BYTES - MAX_COMMENT_BYTES);
  for (let at = view.byteLength - END_RECORD_BYTES; at >= lowest; at--) {
    if (view.getUint32(at, true) === END_SIGNATURE && at + END_RECORD_BYTES + view.getUint16(at + 20, true) <= view.byteLength) return at;
  }
  throw damaged();
}

/** Refuse ZIP64 and multi-disk archives, which this reader does not follow. */
function refuseUnsupportedArchive(view: DataView, end: number, fields: { offset: number; size: number; count: number }): void {
  const isZip64Locator = end >= 20 && view.getUint32(end - 20, true) === ZIP64_LOCATOR_SIGNATURE;
  const hasZip64Marker = fields.count === ZIP64_MARKER_16 || fields.size === ZIP64_MARKER_32 || fields.offset === ZIP64_MARKER_32;
  if (isZip64Locator || hasZip64Marker) throw new PackageRefusal("ZIP64 archives are not supported");
  const isSingleDisk = view.getUint16(end + 4, true) === 0 && view.getUint16(end + 6, true) === 0 && view.getUint16(end + 8, true) === fields.count;
  if (!isSingleDisk) throw new PackageRefusal("multi-disk ZIP archives are not supported");
}

/** Where the central directory is and how many entries it holds. */
function directoryLocation(view: DataView): { offset: number; size: number; count: number } {
  const end = findEndRecord(view);
  const fields = { count: view.getUint16(end + 10, true), size: view.getUint32(end + 12, true), offset: view.getUint32(end + 16, true) };
  refuseUnsupportedArchive(view, end, fields);
  if (fields.offset + fields.size > end) throw damaged();
  return fields;
}

/** Whether a central entry's extra field carries a ZIP64 record. */
function hasZip64Extra(view: DataView, start: number, length: number): boolean {
  for (let at = start; at + 4 <= start + length; ) {
    if (view.getUint16(at, true) === ZIP64_EXTRA_ID) return true;
    at += 4 + view.getUint16(at + 2, true);
  }
  return false;
}

/** Where an entry's data starts, once its own header agrees with the directory about its name and method. */
function dataOffset(bytes: Uint8Array, view: DataView, entry: Omit<ZipEntryInfo, "dataOffset">): number {
  const at = entry.localOffset;
  if (at + LOCAL_HEADER_BYTES > view.byteLength || view.getUint32(at, true) !== LOCAL_SIGNATURE) throw damaged();
  const nameEnd = at + LOCAL_HEADER_BYTES + view.getUint16(at + 26, true);
  const localName = new TextDecoder().decode(bytes.subarray(at + LOCAL_HEADER_BYTES, nameEnd));
  if (localName !== entry.name || view.getUint16(at + 8, true) !== entry.method) throw new PackageRefusal(`ZIP entry "${entry.name}" does not match its own header`);
  return nameEnd + view.getUint16(at + 28, true);
}

/** Refuse entries that share bytes with each other or with the central directory. */
function refuseOverlaps(entries: readonly ZipEntryInfo[], directoryOffset: number): void {
  const inOrder = [...entries].sort((a, b) => a.localOffset - b.localOffset);
  for (const [index, entry] of inOrder.entries()) {
    const limit = inOrder[index + 1]?.localOffset ?? directoryOffset;
    if (entry.dataOffset + entry.compressedSize > limit) throw new PackageRefusal(`ZIP entry "${entry.name}" overlaps other data in the archive`);
  }
}

function readEntry(bytes: Uint8Array, view: DataView, at: number): { entry: ZipEntryInfo; next: number } {
  if (at + CENTRAL_HEADER_BYTES > view.byteLength || view.getUint32(at, true) !== CENTRAL_SIGNATURE) throw damaged();
  const nameLength = view.getUint16(at + 28, true);
  const extraLength = view.getUint16(at + 30, true);
  const commentLength = view.getUint16(at + 32, true);
  const next = at + CENTRAL_HEADER_BYTES + nameLength + extraLength + commentLength;
  if (next > view.byteLength) throw damaged();
  const name = new TextDecoder().decode(bytes.subarray(at + CENTRAL_HEADER_BYTES, at + CENTRAL_HEADER_BYTES + nameLength));
  if (view.getUint16(at + 8, true) & ENCRYPTED_FLAG) throw new PackageRefusal(`encrypted ZIP entry "${name}"`);
  const compressedSize = view.getUint32(at + 20, true);
  const uncompressedSize = view.getUint32(at + 24, true);
  const sizesAreMarkers = compressedSize === ZIP64_MARKER_32 || uncompressedSize === ZIP64_MARKER_32;
  if (sizesAreMarkers || hasZip64Extra(view, at + CENTRAL_HEADER_BYTES + nameLength, extraLength)) throw new PackageRefusal("ZIP64 archives are not supported");
  const listed = { name, method: view.getUint16(at + 10, true), checksum: view.getUint32(at + 16, true), compressedSize, uncompressedSize, localOffset: view.getUint32(at + 42, true) };
  return { entry: { ...listed, dataOffset: dataOffset(bytes, view, listed) }, next };
}

/**
 * Every entry of the archive, in directory order.
 *
 * @throws {PackageRefusal} For a truncated or damaged archive, ZIP64, multi-disk, an encrypted entry, a duplicate name, entries that overlap or do not match their own headers, or an over-limit declared total.
 */
export function readZipDirectory(bytes: Uint8Array): ZipEntryInfo[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const { offset, size, count } = directoryLocation(view);
  const entries: ZipEntryInfo[] = [];
  const seen = new Set<string>();
  let at = offset;
  for (let index = 0; index < count; index++) {
    const { entry, next } = readEntry(bytes, view, at);
    const key = entry.name.toLowerCase();
    if (seen.has(key)) throw new PackageRefusal(`duplicate ZIP entry name "${entry.name}"`);
    seen.add(key);
    entries.push(entry);
    at = next;
  }
  if (at !== offset + size) throw damaged();
  refuseOverlaps(entries, offset);
  const declared = entries.reduce((sum, entry) => sum + entry.uncompressedSize, 0);
  if (declared > MAX_DECLARED_PACKAGE_BYTES) {
    throw new PackageRefusal(`declared expanded size ${declared} bytes is over the ${MAX_DECLARED_PACKAGE_BYTES} byte limit`);
  }
  return entries;
}

/**
 * The bytes of one entry, never more than `cap`.
 *
 * @throws {PackageRefusal} When the entry's data is damaged, uses an unsupported method, or expands past `cap`.
 */
export function readZipEntry(bytes: Uint8Array, entry: ZipEntryInfo, cap: number): Buffer {
  const data = Buffer.from(bytes.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize));
  const body = expand(data, entry, cap);
  if (body.length !== entry.uncompressedSize) throw new PackageRefusal(`${entry.name} is damaged (its size does not match)`);
  if (crc32(body) !== entry.checksum) throw new PackageRefusal(`${entry.name} is damaged (its checksum does not match)`);
  return body;
}

/** An entry's data as it was before compression, never more than `cap`. */
function expand(data: Buffer, entry: ZipEntryInfo, cap: number): Buffer {
  if (entry.method === STORED) return exceedsCap(data.length, cap, entry.name) ?? data;
  if (entry.method !== DEFLATED) throw new PackageRefusal(`ZIP entry "${entry.name}" uses an unsupported compression method`);
  try {
    return inflateRawSync(data, { maxOutputLength: cap });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") throw new PackageRefusal(`${entry.name} expands past its ${cap} byte cap`);
    throw damaged();
  }
}

/** A refusal when `length` is over `cap`, else undefined. */
function exceedsCap(length: number, cap: number, name: string): never | undefined {
  if (length > cap) throw new PackageRefusal(`${name} expands past its ${cap} byte cap`);
  return undefined;
}
