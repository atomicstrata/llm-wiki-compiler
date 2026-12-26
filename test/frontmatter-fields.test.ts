/**
 * @file Setting single frontmatter fields: only the named fields change, and
 * every comment, number, quote and line end around them stays as it was.
 */

import { describe, expect, it } from "bun:test";
import { withFrontmatterFields } from "../src/utils/frontmatter-fields.js";
import { parseFrontmatter } from "../src/utils/markdown.js";

const page = (...lines: string[]) => ["---", ...lines, "---", "", "Body.", ""].join("\n");
const ID = "externalId: 9007199254740993 # keep";

describe("withFrontmatterFields", () => {
  it.each([
    ["a list with a comment after it", ["tags:", "  - old", "", "  # about the id", ID], ["tags:", "  - new", "", "  # about the id", ID]],
    ["a list that is not indented", ["tags:", "- old", "- new", "# about the id", ID], ["tags:", "  - new", "# about the id", ID]],
    ["a flow list over two lines", ["tags: [old,", "  new]", ID], ["tags:", "  - new", ID]],
    ["a list whose last item is a text over lines", ["tags:", "  - |-", "    old", "    # secret", "  # about the id", ID], ["tags:", "  - new", "  # about the id", ID]],
    ["a quoted name", ['"tags": [old]', ID], ["tags:", "  - new", ID]],
    ["a name in single quotes with a space", ["'tags' : [old]", ID], ["tags:", "  - new", ID]],
    ["no such field", [ID], [ID, "tags:", "  - new"]],
    ["the value already", ["tags: [ new ] # mine", ID], ["tags: [ new ] # mine", ID]],
  ])("sets a list in a block with %s", (_name, before, after) => {
    expect(withFrontmatterFields(page(...before), { tags: ["new"] })).toBe(page(...after));
  });

  it.each([
    ["a block text", ["summary: |-", "  Old.", "  # secret", ID]],
    ["a folded text with a comment on its first line", ["summary: >- # note", "  Old.", "", "  # secret", ID]],
    ["a text in double quotes over lines", ['summary: "Old.', '  # secret"', ID]],
    ["a text in single quotes over lines", ["summary: 'Old.", "  # secret'", ID]],
    ["a block text that starts on the next line", ["summary:", "  |-", "  Old.", "  # secret", ID]],
    ["a quoted text that starts on the next line", ["summary:", '  "Old.', '  # secret"', ID]],
    ["a block text with its last blank lines", ["summary: |+", "  Old.", "  # secret", "", ID]],
  ])("leaves nothing of %s", (_name, before) => {
    expect(withFrontmatterFields(page(...before), { summary: "New." })).toBe(page("summary: New.", ID));
  });

  it.each(['summary: "Old."', "summary: 'Old.'", "summary: Old.", "summary: |-\n  Old.", "summary:"])("keeps a comment behind %j", (before) => {
    expect(withFrontmatterFields(page(before, "", " # keep", ID), { summary: "New." })).toBe(page("summary: New.", "", " # keep", ID));
  });

  it("writes a flow mapping whole", () => {
    const content = withFrontmatterFields(page("{title: Idea, tags: [old], mine: 1}"), { tags: ["new"] })!;
    expect(parseFrontmatter(content)).toEqual({ meta: { title: "Idea", tags: ["new"], mine: 1 }, body: "\nBody.\n" });
  });
});
