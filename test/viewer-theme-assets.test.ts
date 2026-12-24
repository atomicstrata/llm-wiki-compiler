/**
 * Build contract for the theme package's bytes in the served viewer tree.
 *
 * The viewer no longer keeps its own copy of the theme maps, fonts or
 * pre-paint resolver: `scripts/copy-viewer-assets.mjs` copies them out of the
 * installed @atomicstrata/themes package and generates the boot script from
 * it. These tests pin that the served files are that package's files
 * unmodified, that the boot script is the package's own output for the
 * viewer's storage keys, and that a rebuild cannot leave a removed file behind.
 */
import { execFile } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { describe, expect, it } from "bun:test";
import { makeTempRoot } from "./fixtures/temp-root.js";
import { SERVED_ASSETS, THEME_PACKAGE_ASSETS } from "./fixtures/viewer-theme-css.js";

const exec = promisify(execFile);
const COPY_SCRIPT = path.resolve("scripts/copy-viewer-assets.mjs");
/** Located through the package's own exports, as the build script does. */
const PACKAGE_ROOT = path.dirname(createRequire(import.meta.url).resolve("@atomicstrata/themes/package.json"));
const BROWSER_MODULES = ["boot-core.js", "index.js", "registry.js", "select.js", "tokens.js"];

/** The preference keys people's browsers already hold; changing either orphans saved choices. */
const VIEWER_THEME_CONFIG = {
  storageKey: "llmwiki.viewer.theme.v1",
  defaultTheme: "scientific-clay",
  legacyPreference: { key: "llmwiki-viewer-theme", values: { light: "nebula-light", dark: "nebula-dark" } },
} as const;

/**
 * The package's own pre-paint output for the viewer's keys. The package builds
 * it from `Function.prototype.toString`, whose text differs between runtimes,
 * so it is generated under Node, the runtime the build runs the copy script in.
 */
async function packagePrepaintSource(): Promise<string> {
  const program = `import { prepaintSource } from "@atomicstrata/themes/prepaint";
process.stdout.write(prepaintSource(${JSON.stringify(VIEWER_THEME_CONFIG)}));`;
  const { stdout } = await exec("node", ["--input-type=module", "-e", program], { maxBuffer: 1 << 20 });
  return stdout;
}

/** Every file under `directory`, as sorted paths relative to it. */
async function filesUnder(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile())
    .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name))).sort();
}

/** Assert each listed file is byte-identical in the served tree and the installed package. */
async function expectSameBytes(servedDirectory: string, packageDirectory: string, files: string[]): Promise<void> {
  for (const file of files) {
    const [served, installed] = await Promise.all([
      readFile(path.join(servedDirectory, file)), readFile(path.join(packageDirectory, file)),
    ]);
    expect(served.equals(installed), `${file} differs from the installed package`).toBe(true);
  }
}

describe("theme package bytes in the served viewer tree", () => {
  const served = path.join(SERVED_ASSETS, THEME_PACKAGE_ASSETS);

  it("serves the package's whole css tree unmodified, fonts included", async () => {
    const packaged = await filesUnder(path.join(PACKAGE_ROOT, "css"));
    expect(await filesUnder(path.join(served, "css"))).toEqual(packaged);
    await expectSameBytes(path.join(served, "css"), path.join(PACKAGE_ROOT, "css"), packaged);
  });

  it("serves exactly the browser module graph behind the package entry, unmodified", async () => {
    expect(await filesUnder(path.join(served, "dist"))).toEqual(BROWSER_MODULES);
    await expectSameBytes(path.join(served, "dist"), path.join(PACKAGE_ROOT, "dist"), BROWSER_MODULES);
  });

  it("keeps the package licence and font notices beside the copied files", async () => {
    await expectSameBytes(served, PACKAGE_ROOT, ["LICENSE", "THIRD_PARTY_NOTICES.txt"]);
  });

  it("generates the boot script from the package for the viewer's existing storage keys", async () => {
    const boot = await readFile(path.join(SERVED_ASSETS, "viewer-theme-boot.js"), "utf8");
    const generated = await packagePrepaintSource();
    expect(boot.endsWith(generated)).toBe(true);
    expect(boot.slice(0, -generated.length)).toMatch(/^\/\*\*[\s\S]*\*\/\n$/);
  });

  it("rebuilds the asset tree from empty, so a removed source file cannot survive", async () => {
    const target = await makeTempRoot("viewer-assets-rebuild");
    const assets = path.join(target, "viewer/assets");
    await mkdir(path.join(assets, "fonts"), { recursive: true });
    await writeFile(path.join(assets, "fonts/stale.woff2"), "stale");
    await writeFile(path.join(target, "unrelated.txt"), "kept");
    await exec(process.execPath, [COPY_SCRIPT, target]);
    expect(await filesUnder(assets)).toEqual(await filesUnder(SERVED_ASSETS));
    expect(await readFile(path.join(target, "unrelated.txt"), "utf8")).toBe("kept");
  });
});
