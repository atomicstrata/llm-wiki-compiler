/**
 * Bind the labeled native theme selector to the pre-paint controller.
 * Resolution and persistence belong to @atomicstrata/themes: the generated
 * viewer-theme-boot.js leaves one controller on the page, and this wrapper
 * hands it to the package's selector binding. The build copies the package's
 * browser modules next to the viewer's, since a page cannot import a bare
 * npm specifier.
 */

// The directory exists only in the built asset tree (scripts/copy-viewer-assets.mjs
// copies it from the installed package), so a source-tree analyzer cannot resolve it.
// fallow-ignore-next-line unresolved-import
import { bindThemeSelect, getThemeController } from "./atomicstrata-themes/dist/index.js";

/**
 * Wire theme selection without navigation, fetching, or graph reconstruction.
 * @returns a function that releases the binding.
 */
export function wireThemeSelect() {
  return bindThemeSelect(document, getThemeController(window));
}
