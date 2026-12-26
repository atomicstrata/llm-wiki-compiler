/**
 * @file test/fixtures/zip-writer.ts
 * @description A tiny stored-entry ZIP writer for synthetic test files. It can
 * deflate chosen entries, flag entries as encrypted, repeat names and cut the
 * archive, so tests can build each damaged shape the inspector must refuse.
 * Standard library only; no zip dependency.
 */

import { crc32, deflateRawSync } from "node:zlib";

/** One archive entry. `deflate` compresses it; `encrypted` sets general-purpose bit 0. */
export interface ZipEntry {
  name: string;
  data: string | Uint8Array;
  deflate?: boolean;
  encrypted?: boolean;
  /** Raw extra field bytes written to the central directory (for ZIP64 tests). */
  centralExtra?: Uint8Array;
  /** Point the central directory at the entry of this name instead of at this one's own data. */
  aliasOf?: string;
  /** Raw extra field bytes written to this entry's own header. */
  localExtra?: Uint8Array;
  /** The header position the central directory gives, when it is not the real one. */
  localOffset?: number;
}

interface EncodedEntry { name: Uint8Array; stored: Uint8Array; raw: Uint8Array; method: number; flags: number; extra: Uint8Array }

function encode(entry: ZipEntry): EncodedEntry {
  const raw = typeof entry.data === "string" ? new TextEncoder().encode(entry.data) : entry.data;
  const stored = entry.deflate ? deflateRawSync(raw) : raw;
  return {
    name: new TextEncoder().encode(entry.name), stored, raw, method: entry.deflate ? 8 : 0,
    flags: entry.encrypted ? 1 : 0, extra: entry.centralExtra ?? new Uint8Array(0),
  };
}

function localHeader(e: EncodedEntry): Uint8Array {
  const view = new DataView(new ArrayBuffer(30));
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, e.flags, true);
  view.setUint16(8, e.method, true);
  view.setUint32(14, crc32(e.raw), true);
  view.setUint32(18, e.stored.length, true);
  view.setUint32(22, e.raw.length, true);
  view.setUint16(26, e.name.length, true);
  return new Uint8Array(view.buffer);
}

function centralHeader(e: EncodedEntry, offset: number): Uint8Array {
  const view = new DataView(new ArrayBuffer(46));
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 20, true);
  view.setUint16(8, e.flags, true);
  view.setUint16(10, e.method, true);
  view.setUint32(16, crc32(e.raw), true);
  view.setUint32(20, e.stored.length, true);
  view.setUint32(24, e.raw.length, true);
  view.setUint16(28, e.name.length, true);
  view.setUint16(30, e.extra.length, true);
  view.setUint32(42, offset, true);
  return new Uint8Array(view.buffer);
}

/** Override the declared uncompressed size of the named entry in the central directory (for over-limit tests). */
export interface ZipOptions { declaredSizes?: Record<string, number> }

/** Build the archive: local entries, central directory, end record. */
export function zip(entries: ZipEntry[], options: ZipOptions = {}): Buffer {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  const offsets = new Map<string, number>();
  let offset = 0;
  for (const entry of entries) {
    const e = encode(entry);
    const localExtra = entry.localExtra ?? new Uint8Array(0);
    const local = localHeader(e);
    new DataView(local.buffer).setUint16(28, localExtra.length, true);
    parts.push(local, e.name, localExtra, e.stored);
    offsets.set(entry.name, offset);
    const header = centralHeader(e, entry.localOffset ?? offsets.get(entry.aliasOf ?? entry.name)!);
    const declared = options.declaredSizes?.[entry.name];
    if (declared !== undefined) new DataView(header.buffer).setUint32(24, declared, true);
    central.push(header, e.name, e.extra);
    offset += 30 + e.name.length + localExtra.length + e.stored.length;
  }
  const directory = Buffer.concat(central);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, directory.length, true);
  end.setUint32(16, offset, true);
  return Buffer.concat([...parts, directory, new Uint8Array(end.buffer)]);
}
