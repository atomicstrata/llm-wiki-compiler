/**
 * Public theme asset and cascade contract.
 * Verify that the browser receives complete token maps, local fonts, and
 * reduced-motion protection while retaining the public structural layers.
 * The maps come from the installed @atomicstrata/themes package through the
 * build, so these tests read the served tree rather than viewer sources.
 */
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import {
  SERVED_ASSETS, THEME_ENTRY, THEME_PACKAGE_ASSETS, servedCss, servedCssWithImports, servedImports, servedThemeTokens,
} from "./fixtures/viewer-theme-css.js";

const PACKAGE_CSS = `${THEME_PACKAGE_ASSETS}/css`;
const DOMAIN_TOKENS = "viewer-domain-tokens.css";
const STRUCTURE = ["content", "chrome", "dashboard", "health", "pipeline", "graph", "material", "journey"];
const THEMES = ["scientific-clay", "minimal", "nebula-light", "nebula-dark"];
const FONT_FACE_COUNT = 13;

describe("public viewer theme CSS", () => {
  it("loads the package maps, ambient layer and aliases before the viewer's own tokens", async () => {
    expect(await servedImports(THEME_ENTRY)).toEqual([
      `${PACKAGE_CSS}/theme.css`,
      `${PACKAGE_CSS}/ambient/scientific-clay.css`,
      `${PACKAGE_CSS}/adapters/llmwiki-public.css`,
      DOMAIN_TOKENS,
    ]);
    const html = await servedCss("index.html");
    const links = [...html.matchAll(/href="\/assets\/viewer-([\w-]+)\.css"/g)].map((m) => m[1]);
    expect(links).toEqual(["tokens", ...STRUCTURE]);
  });

  it("defines every public structural token and every alias target", async () => {
    const foundation = await servedCssWithImports(THEME_ENTRY);
    const structure = await Promise.all(STRUCTURE.map((name) => servedCss(`viewer-${name}.css`)));
    const declarations = new Set([...foundation.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
    for (const match of [foundation, ...structure].join("\n").matchAll(/var\((--[\w-]+)/g)) {
      expect(declarations.has(match[1]), `missing ${match[1]}`).toBe(true);
    }
    for (const css of structure) expect(css).not.toMatch(/--[\w-]+\s*:/);
  });

  it.each(THEMES)("resolves every token for %s in both system schemes", async (theme) => {
    for (const scheme of ["light", "dark"] as const) {
      const tokens = await servedThemeTokens(theme, scheme);
      expect(tokens.get("bg-shell")).toBe(tokens.get("canvas"));
      expect(tokens.get("graph-canvas")).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("ships the thirteen font faces as local WOFF2 files beside their stylesheets", async () => {
    const fontDirectory = path.join(SERVED_ASSETS, PACKAGE_CSS, "fonts");
    const fontSheets = (await servedImports(`${PACKAGE_CSS}/fonts.css`)).map(servedCss);
    const css = (await Promise.all(fontSheets)).join("\n");
    const urls = [...css.matchAll(/url\("\.\/([^"/]+)"\)/g)].map((m) => m[1]).sort();
    expect(urls).toHaveLength(FONT_FACE_COUNT);
    expect(css).not.toMatch(/url\("(?!\.\/)/);
    expect(urls).toEqual((await readdir(fontDirectory)).filter((name) => name.endsWith(".woff2")).sort());
    for (const name of urls) expect((await readFile(path.join(fontDirectory, name))).subarray(0, 4).toString()).toBe("wOF2");
  });

  it("keeps the viewer's own tokens scoped, value-only and free of product-specific rules", async () => {
    const css = await servedCss(DOMAIN_TOKENS);
    expect(css).not.toMatch(/https?:|autosci|newsroom|hypothesis|experiment|edition/);
    const selectors = [...css.matchAll(/(?:^|\})\s*([^{}@]+)\{/g)].flatMap((m) => m[1].split(",")).map((s) => s.trim());
    for (const selector of selectors) expect(selector).toMatch(/^(?::root|\[data-theme="[\w-]+"\])$/);
    const schemeScopes = [...css.matchAll(/@media \(prefers-color-scheme: \w+\)\s*\{\s*([^{]+)\{/g)].map((m) => m[1].trim());
    expect(schemeScopes.length).toBeGreaterThan(0);
    for (const scope of schemeScopes) expect(scope).toBe('[data-theme="minimal"]');
  });

  it("lets only Minimal follow the operating system", async () => {
    for (const theme of THEMES) {
      const [light, dark] = await Promise.all([servedThemeTokens(theme, "light"), servedThemeTokens(theme, "dark")]);
      const followsSystem = [...light].some(([name, value]) => dark.get(name) !== value);
      expect(followsSystem, theme).toBe(theme === "minimal");
    }
  });

  it("stops ambient animation and preserves universal keyboard focus", async () => {
    const css = await servedCss(THEME_ENTRY);
    expect(css).toMatch(/:focus-visible\s*\{[^}]*outline:/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*animation: none !important/);
    expect(css).toMatch(/\*, \*::before, \*::after/);
    expect(css).toContain("transition: none !important");
    const ambient = await servedCss(`${PACKAGE_CSS}/ambient/scientific-clay.css`);
    expect([...ambient.matchAll(/animation: ([\w-]+)/g)]).toHaveLength(3);
    const shell = await servedCss("index.html");
    expect(shell).toContain('<body data-theme-ambient="page">');
    expect(shell).toContain('class="app-layout" data-theme-ambient="frame"');
  });
});
