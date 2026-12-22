/**
 * @file test/fixtures/read-write-open-recorder.ts
 * @description A recording wrapper around the real `fs/promises.open` for `vi.mock("fs/promises", ...)`: every
 * read-write open (the only flag the portable directory and leaf sync use) is appended to a caller-owned list as
 * a resolved path before the real open runs, so a test can prove WHERE and HOW OFTEN a write tried to open.
 * An optional hook runs first and may throw to inject a deterministic open failure.
 */
import { constants } from "node:fs";
import path from "node:path";
import type * as fsPromises from "node:fs/promises";

/** Wrap `realOpen`, appending each O_RDWR open's resolved path to `opens` (after `beforeOpen`, which may throw). */
export function recordReadWriteOpens(
  realOpen: typeof fsPromises.open, opens: string[], beforeOpen?: () => void,
): typeof fsPromises.open {
  return ((file: string, flags?: number, ...rest: unknown[]) => {
    if (flags === constants.O_RDWR) {
      opens.push(path.resolve(String(file)));
      beforeOpen?.();
    }
    return (realOpen as (...all: unknown[]) => unknown)(file, flags, ...rest);
  }) as typeof fsPromises.open;
}
