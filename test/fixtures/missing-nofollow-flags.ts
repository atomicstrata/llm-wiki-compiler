/**
 * @file test/fixtures/missing-nofollow-flags.ts
 * @description Simulates a platform with NO strict-durability mechanism for one test file: no `O_NOFOLLOW` or
 * `O_DIRECTORY`, and not Windows (which has its own portable binding), so strict writes are genuinely unavailable
 * on every host, including native Windows.
 *
 * Import this module STATICALLY, then register `vi.mock("node:fs", () => missingFlagsFs())` in the test file.
 * The real module is copied here before any mock exists. Bun keeps a module mock for the whole process, so the
 * flags vanish only while {@link setNoFollowFlagsMissing}(true) is in effect; otherwise the native values show.
 */
import * as nodeFs from "node:fs";

const realFs = { ...nodeFs };
const NATIVE = { O_NOFOLLOW: realFs.constants.O_NOFOLLOW, O_DIRECTORY: realFs.constants.O_DIRECTORY };
const realPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
let flagsMissing = false;

/** Whether this runtime really supports strict durability (the flags, or Windows' portable binding), simulation aside. */
export const runtimeSupportsStrictDurability = (Boolean(NATIVE.O_NOFOLLOW) && Boolean(NATIVE.O_DIRECTORY)) || realPlatform.value === "win32";

/**
 * Turn the simulated runtime on (flags missing, `simulatedPlatform` reported: `linux` by default, so no strict
 * mechanism exists, or `win32` to take the portable Windows binding on any host) or off (the real runtime again).
 */
export function setNoFollowFlagsMissing(missing: boolean, simulatedPlatform: NodeJS.Platform = "linux"): void {
  flagsMissing = missing;
  Object.defineProperty(process, "platform", missing ? { value: simulatedPlatform } : realPlatform);
}

/** The `node:fs` replacement for `vi.mock`: the real module whose two flags honour the simulation. */
export function missingFlagsFs(): typeof nodeFs {
  const constants = { ...realFs.constants };
  for (const [name, native] of Object.entries(NATIVE)) {
    Object.defineProperty(constants, name, { enumerable: true, get: () => (flagsMissing ? undefined : native) });
  }
  return { ...realFs, constants } as typeof nodeFs;
}
