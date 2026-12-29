/**
 * New palette contrast regression for links rendered on recessed surfaces.
 * The Minimal accent was readable on white but fell below 4.5:1 on controls,
 * navigation, and code surfaces. Read the palette the viewer actually serves.
 */
import { describe, expect, it } from "bun:test";
import { contrast } from "./fixtures/color-contrast.js";
import { servedThemeTokens } from "./fixtures/viewer-theme-css.js";

/** Read an opaque token from Minimal's light scheme. */
function lightToken(tokens: Map<string, string>, name: string): string {
  const value = tokens.get(name);
  if (!value || !/^#[a-f0-9]{6}$/.test(value)) throw new Error(`Missing opaque ${name}`);
  return value;
}

describe("Minimal light link contrast", () => {
  it.each(["surface-recessed", "surface-raised", "surface-muted"])("clears 4.5:1 on %s", async (surface) => {
    const tokens = await servedThemeTokens("minimal", "light");
    expect(contrast(lightToken(tokens, "text-interactive"), lightToken(tokens, surface))).toBeGreaterThanOrEqual(4.5);
  });
});
