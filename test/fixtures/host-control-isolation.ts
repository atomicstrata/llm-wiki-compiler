/**
 * @file test/fixtures/host-control-isolation.ts
 * @description Points the operator config and cache roots at a temporary tree on EVERY platform, so a test that
 * registers projects or writes operator state can never touch the developer's real profile.
 *
 * WHY MORE THAN XDG. `src/operator-state/paths.ts` resolves the config root from `%APPDATA%` first and the cache root
 * from `%LOCALAPPDATA%` first on Windows, and from `XDG_CONFIG_HOME` / `XDG_CACHE_HOME` only when those are unset or
 * not absolute (Windows known-folder variables are the per-user locations Microsoft documents for application data,
 * Known Folders / environment variables). A stub that sets only the XDG pair leaves the real profile in force there,
 * and a registration made under it persists outside the test. The same temporary directories are therefore set under
 * both names, and {@link assertHostControlRootWithin} proves the effective control root is under the temporary tree
 * BEFORE the first registration, restoring the environment and throwing otherwise.
 *
 * Environment changes go through `stubEnv`, so one `restoreEnv()` (the suites' existing teardown) puts every variable
 * back, including the ones that were not set.
 */
import path from "node:path";
import { restoreEnv, stubEnv } from "../stubs.js";
import { localControlRoot } from "../../src/portable/host/local-registry.js";
import { operatorRootEnv } from "./operator-root-env.js";

/** Stub every variable that selects the operator roots in THIS process until `restoreEnv()`. */
export function isolateOperatorRoots(configRoot: string, cacheRoot: string): void {
  for (const [name, value] of Object.entries(operatorRootEnv(configRoot, cacheRoot))) stubEnv(name, value);
}

/** Whether `candidate` is `parent` or inside it, compared by `path.relative` so separators and drives are handled natively. */
function isWithin(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

/**
 * Prove the host control root now in force is inside `temporaryRoot`; on a miss restore the environment and throw, so
 * no registration can be made against a real profile. Call it after {@link isolateOperatorRoots}, before registering.
 *
 * @returns The effective control root.
 */
export function assertHostControlRootWithin(temporaryRoot: string): string {
  const control = localControlRoot();
  if (isWithin(temporaryRoot, control)) return control;
  restoreEnv();
  throw new Error(`the host control root ${control} is not under the temporary root ${temporaryRoot}; refusing to register against a real profile`);
}
