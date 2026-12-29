/**
 * Read the viewer's theme stylesheets as the browser receives them.
 *
 * The theme maps, fonts and public aliases are no longer viewer sources: the
 * build copies them out of the installed @atomicstrata/themes package into
 * `dist/viewer/assets/`. Tests therefore read the built tree (`bun run test` builds
 * it before any test file loads), follow `@import` the way a
 * browser does, and resolve custom properties with the package's own cascade
 * reader instead of slicing one file by hand.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { cascadeTokens, parseTokenRules, resolveTokens, type ColourScheme } from "@atomicstrata/themes/checks";

/**
 * The asset tree the viewer server serves under `/assets/`. The server module
 * is bundled into the core package, so `ASSETS_DIR` resolves beside that
 * bundle; the facade's `dist/viewer/assets/` is a second copy from the same
 * build script.
 */
export const SERVED_ASSETS = path.resolve("packages/llmwiki-core/dist/viewer/assets");
/** Where the build puts the theme package, relative to {@link SERVED_ASSETS}. */
export const THEME_PACKAGE_ASSETS = "atomicstrata-themes";
/** The stylesheet the shell links first; it imports every theme layer. */
export const THEME_ENTRY = "viewer-tokens.css";

const COMMENT = /\/\*[\s\S]*?\*\//g;
const IMPORT = /@import url\("([^"]+)"\);/g;

/** One served stylesheet with comments removed, so tests inspect declarations only. */
export async function servedCss(file: string): Promise<string> {
  return (await readFile(path.join(SERVED_ASSETS, file), "utf8")).replace(COMMENT, "");
}

/** The served paths a stylesheet imports, in source order, relative to the asset root. */
export async function servedImports(file: string): Promise<string[]> {
  const css = await servedCss(file);
  return [...css.matchAll(IMPORT)].map((match) => path.posix.join(path.posix.dirname(file), match[1]));
}

/** A stylesheet with every `@import` replaced by the imported text, depth first. */
export async function servedCssWithImports(file: string): Promise<string> {
  const imported = await Promise.all((await servedImports(file)).map(servedCssWithImports));
  const own = await servedCss(file);
  return own.replace(IMPORT, () => imported.shift() ?? "");
}

/** Every custom property a root stamped with `theme` resolves, keyed without the leading `--`. */
export async function servedThemeTokens(theme: string, scheme: ColourScheme): Promise<Map<string, string>> {
  const rules = parseTokenRules(await servedCssWithImports(THEME_ENTRY));
  return resolveTokens(cascadeTokens(rules, theme, scheme));
}
