/**
 * @file test/orphan-page-crlf.test.ts
 * @description `orphanPage` must mark a page `orphaned: true` whatever line
 * ending its frontmatter uses. A concept page checked out with CRLF line
 * endings (e.g. git `core.autocrlf` on Windows) used to come back unchanged.
 */

import { describe, it, expect } from "bun:test";
import { mkdir, writeFile } from "fs/promises";
import path from "path";
import { orphanPage, localOrphanPassSteps } from "../src/compiler/orphan.js";
import { parseFrontmatter } from "../src/utils/markdown.js";
import { CONCEPTS_DIR } from "../src/utils/constants.js";
import { useConfinementRoots } from "./fixtures/confinement-roots.js";

const ctx = useConfinementRoots("orphan-crlf");

/** Write a concept page and orphan it through the local step set. */
async function orphanWritten(content: string): Promise<string> {
  await mkdir(path.join(ctx.root, CONCEPTS_DIR), { recursive: true });
  await writeFile(path.join(ctx.root, CONCEPTS_DIR, "page.md"), content, "utf-8");
  const write = await orphanPage(localOrphanPassSteps, ctx.root, "page", "source deleted");
  return write?.body ?? "";
}

describe("orphanPage frontmatter line endings", () => {
  it("marks an LF page as orphaned", async () => {
    const body = await orphanWritten("---\ntitle: Page\n---\n\nBody.\n");
    expect(parseFrontmatter(body).meta.orphaned).toBe(true);
  });

  it("marks a CRLF page as orphaned", async () => {
    const body = await orphanWritten("---\r\ntitle: Page\r\n---\r\n\r\nBody.\r\n");
    expect(parseFrontmatter(body).meta.orphaned).toBe(true);
    expect(parseFrontmatter(body).meta.title).toBe("Page");
    expect(body).toBe("---\r\norphaned: true\r\ntitle: Page\r\n---\r\n\r\nBody.\r\n");
  });

  it("leaves a body separator alone when there is no opening frontmatter fence", async () => {
    const content = "# Page\n\nIntroduction.\n\n---\n\nBody.\n";
    expect(await orphanWritten(content)).toBe(content);
  });
});
