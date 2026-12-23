/**
 * @file test/atomic-write-confine-options-not-spread.test.ts
 * @description The strict atomic writers must honour `confineRoot` and `exactParent` whatever shape the caller's
 * options object has. Copying an options object with a spread keeps only its own enumerable properties, so a value
 * inherited from a prototype (here a getter) or defined as non-enumerable would silently disappear and the write
 * would run unconfined; that holds on every platform. Each case builds options of one of those shapes, adds the
 * writer's own flag to that same object (never by spreading it, which would destroy the shape under test), and writes
 * OUTSIDE the root: the write must be refused and leave nothing behind. The same options writing INSIDE the root
 * must still succeed, so a refusal is the confinement and not a broken fixture.
 */
import { describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { atomicStreamCreateOnlyDurable, atomicWrite, type AtomicWriteOptions } from "../src/utils/atomic-write.js";
import { useTempRoot } from "./fixtures/temp-root.js";

const BYTES = "payload";

/** Options whose confinement lives on the prototype behind getters: an own-property copy sees nothing. */
function inheritedGetterOptions(confineRoot: string): AtomicWriteOptions {
  return Object.create({
    get confineRoot() { return confineRoot; },
    get exactParent() { return true; },
  });
}

/** Options whose confinement is own but non-enumerable: `{ ...options }` drops it. */
function nonEnumerableOptions(confineRoot: string): AtomicWriteOptions {
  const options: AtomicWriteOptions = {};
  Object.defineProperty(options, "confineRoot", { value: confineRoot, enumerable: false });
  Object.defineProperty(options, "exactParent", { value: true, enumerable: false });
  return options;
}

const SHAPES = [
  ["an inherited getter", inheritedGetterOptions],
  ["a non-enumerable property", nonEnumerableOptions],
] as const;

type Writer = (target: string, options: AtomicWriteOptions) => Promise<unknown>;
const WRITERS: ReadonlyArray<readonly [string, Writer]> = [
  ["strict replacing write", (target, options) => atomicWrite(target, BYTES, Object.assign(options, { strictDurability: true }))],
  ["strict create-only write", (target, options) => atomicWrite(target, BYTES, Object.assign(options, { createOnly: true }))],
  ["streamed create-only", (target, options) => atomicStreamCreateOnlyDurable(path.dirname(target), path.basename(target), async (handle) => {
    await handle.write(BYTES);
    return BYTES.length;
  }, options)],
];

describe("confinement options are honoured however they are defined", () => {
  const ctx = useTempRoot();

  for (const [shape, makeOptions] of SHAPES) {
    for (const [writerName, write] of WRITERS) {
      it(`${writerName} with ${shape}: refuses a target outside the root and allows one inside`, async () => {
        const root = path.join(ctx.dir, "project");
        const outside = path.join(ctx.dir, "elsewhere", "leak.txt");
        await mkdir(root, { recursive: true });
        const options = makeOptions(root);

        await expect(write(outside, options)).rejects.toThrow();
        expect(existsSync(outside)).toBe(false);

        const inside = path.join(root, "wiki", "ok.txt");
        await write(inside, options);
        expect(await readFile(inside, "utf8")).toBe(BYTES);
      });
    }
  }
});
