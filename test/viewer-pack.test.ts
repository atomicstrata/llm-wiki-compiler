/**
 * Asset-packaging contract: `npm pack` must include every viewer asset
 * the runtime server reads from `dist/viewer/assets/`. If a future
 * package.json change drops `dist/` from `files`, or the tsup
 * `onSuccess` hook silently fails to populate the assets directory,
 * the published tarball would ship a viewer that 500s on `GET /`.
 *
 * Two tarballs carry the tree. The viewer server is bundled into
 * `@atomicstrata/llmwiki-core`, so that package's copy is the one a running
 * viewer serves; the facade ships a second copy from the same build script.
 * Both are checked, including the files the build copies out of the installed
 * `@atomicstrata/themes` package, which is a build-time dependency only.
 *
 * Uses `npm pack --dry-run --json` so the test inspects the file list
 * without writing a tarball into the working tree.
 */

import { describe, it, expect } from "bun:test";
import { execFile } from "child_process";
import { promisify } from "util";
import { npmCommand } from "./fixtures/npm-command.js";

const exec = promisify(execFile);

/** Where the build copies the installed @atomicstrata/themes package. */
const THEME_PACKAGE = "dist/viewer/assets/atomicstrata-themes";

const THEME_FONT_FILES = [
  "dm-sans-latin-400-normal.woff2",
  "dm-sans-latin-500-normal.woff2",
  "dm-sans-latin-700-normal.woff2",
  "nunito-latin-700-normal.woff2",
  "nunito-latin-800-normal.woff2",
  "nunito-latin-900-normal.woff2",
  "space-grotesk-latin-400-normal.woff2",
  "space-grotesk-latin-500-normal.woff2",
  "space-grotesk-latin-600-normal.woff2",
  "space-grotesk-latin-700-normal.woff2",
  "jetbrains-mono-latin-400-normal.woff2",
  "jetbrains-mono-latin-500-normal.woff2",
  "jetbrains-mono-latin-600-normal.woff2",
];

const REQUIRED_ASSETS = [
  "dist/viewer/assets/viewer-domain-tokens.css",
  "dist/viewer/assets/viewer-material.css",
  // Copied from the theme package: stylesheets, the fonts beside them, the
  // browser module graph behind the selector binding, and its notices.
  ...["theme.css", "fonts.css", "foundations.css", "tokens/base.css"].map((file) => `${THEME_PACKAGE}/css/${file}`),
  ...["minimal", "scientific-clay", "nebula"].map((name) => `${THEME_PACKAGE}/css/themes/${name}.css`),
  `${THEME_PACKAGE}/css/ambient/scientific-clay.css`,
  `${THEME_PACKAGE}/css/adapters/llmwiki-public.css`,
  ...["dm-sans", "nunito", "space-grotesk", "jetbrains-mono"].map((family) => `${THEME_PACKAGE}/css/fonts/${family}.css`),
  ...THEME_FONT_FILES.map((file) => `${THEME_PACKAGE}/css/fonts/${file}`),
  ...["index", "boot-core", "select", "registry", "tokens"].map((name) => `${THEME_PACKAGE}/dist/${name}.js`),
  `${THEME_PACKAGE}/LICENSE`,
  `${THEME_PACKAGE}/THIRD_PARTY_NOTICES.txt`,

  "dist/viewer/assets/index.html",
  "dist/viewer/assets/viewer-content.css",
  "dist/viewer/assets/viewer.js",
  "dist/viewer/assets/viewer-dom.js",
  "dist/viewer/assets/viewer-format.js",
  "dist/viewer/assets/viewer-header.js",
  "dist/viewer/assets/viewer-search.js",
  "dist/viewer/assets/viewer-sidebar.js",
  "dist/viewer/assets/viewer-rail.js",
  "dist/viewer/assets/viewer-lists.js",
  "dist/viewer/assets/viewer-reviews.js",
  "dist/viewer/assets/viewer-workflows.js",
  "dist/viewer/assets/viewer-graph.js",
  "dist/viewer/assets/d3.min.js",
  "dist/viewer/assets/THIRD_PARTY_NOTICES.txt",
  "dist/viewer/assets/llmwiki-logo-64.png",
  "dist/viewer/assets/viewer-tokens.css",
  "dist/viewer/assets/viewer-chrome.css",
  "dist/viewer/assets/viewer-theme-boot.js",
  "dist/viewer/assets/viewer-theme.js",
  "dist/viewer/assets/viewer-dashboard.css",
  "dist/viewer/assets/viewer-dashboard.js",
  "dist/viewer/assets/viewer-pattern.js",
  "dist/viewer/assets/viewer-stat-card.js",
  "dist/viewer/assets/viewer-health.js",
  "dist/viewer/assets/viewer-health-lint.js",
  "dist/viewer/assets/viewer-health.css",
  "dist/viewer/assets/viewer-pipeline.js",
  "dist/viewer/assets/viewer-pipeline-model.js",
  "dist/viewer/assets/viewer-pipeline.css",
  "dist/viewer/assets/viewer-graph.css",
  // Imported by viewer-rail.js. A page route fails to render without them, and
  // the failure would be a bare import 404 in the browser console rather than
  // anything the server reports — which is why they are guarded here.
  "dist/viewer/assets/viewer-entity-fields.js",
  "dist/viewer/assets/viewer-field-format.js",
];

interface PackEntry {
  path: string;
}
interface PackReport {
  files: PackEntry[];
}

/** Sources this migration replaced; a stale copy in the tarball would be dead weight. */
const REMOVED_ASSET_PREFIXES = [
  "dist/viewer/assets/fonts/",
  "dist/viewer/assets/themes/",
  "dist/viewer/assets/viewer-fonts.css",
];

/** The package whose bundle holds the viewer server, and so the tree it serves. */
const SERVER_PACKAGE = "@atomicstrata/llmwiki-core";

/** List the files `npm pack` would put in the facade's tarball, or a workspace's. */
async function packedFiles(workspace?: string): Promise<Set<string>> {
  const scope = workspace ? ["--workspace", workspace] : [];
  const { stdout } = await exec(...npmCommand(["pack", "--dry-run", "--json", "--ignore-scripts", ...scope]), {
    cwd: process.cwd(),
    maxBuffer: 4 * 1024 * 1024,
  });
  const reports = JSON.parse(stdout) as PackReport[];
  expect(reports.length).toBeGreaterThan(0);
  return new Set(reports[0].files.map((f) => f.path));
}

describe.each([
  ["the facade package", undefined],
  ["the core package that serves the viewer", SERVER_PACKAGE],
])("npm pack — viewer asset inclusion in %s", (_label, workspace) => {
  it("ships every dist/viewer/assets/* file the server reads at runtime", async () => {
    const files = await packedFiles(workspace);
    for (const asset of REQUIRED_ASSETS) {
      expect(files.has(asset), `expected pack to include ${asset}`).toBe(true);
    }
  });

  it("ships one copy of the theme sources, with no replaced viewer file left behind", async () => {
    const stale = [...await packedFiles(workspace)].filter((file) => REMOVED_ASSET_PREFIXES.some((prefix) => file.startsWith(prefix)));
    expect(stale).toEqual([]);
  });
});
