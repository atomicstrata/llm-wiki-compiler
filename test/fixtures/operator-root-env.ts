/**
 * @file test/fixtures/operator-root-env.ts
 * @description The environment variables that select the operator config and cache roots, as ONE mapping, free of any
 * `src` import so a suite that loads only the built artifact can use it. On Windows `src/operator-state/paths.ts`
 * prefers `%APPDATA%` (config) and `%LOCALAPPDATA%` (cache) over the XDG pair, so a temporary root must be given under
 * both names; see `host-control-isolation.ts` for the in-process stub and the temporary-root proof.
 */

/** The variables a process needs to resolve `configRoot` and `cacheRoot` as its operator roots, on any platform. */
export function operatorRootEnv(configRoot: string, cacheRoot: string): Record<string, string> {
  return { XDG_CONFIG_HOME: configRoot, APPDATA: configRoot, XDG_CACHE_HOME: cacheRoot, LOCALAPPDATA: cacheRoot };
}
