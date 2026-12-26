/**
 * @file test/pdf-line-end-hyphens.test.ts
 * @description A word a PDF splits across two lines is saved whole, so it can be
 * searched and quoted. A hyphen that may belong to the word is left as it was.
 */

import { describe, expect, it } from "bun:test";
import { extractPdf } from "../src/ingest/pdf.js";
import { joinLineEndHyphens } from "../src/ingest/line-end-hyphens.js";
import { pagedPdf } from "./fixtures/paged-pdf.js";

describe("words split at a line end", () => {
  it("saves the whole word when a PDF is read, and keeps the page lines", async () => {
    const pdf = pagedPdf(["The inter-\nnational survey", "Pier repairs con-", "tinue in May"]);
    const { content } = await extractPdf(new Uint8Array(pdf), "survey.pdf");
    expect(content).toContain("The international\nsurvey");
    expect(content).toContain("-- 1 of 3 --");
    expect(content).toContain("con-");
  });

  const joined: [name: string, text: string, expected: string][] = [
    ["moves the rest of the word up", "an inter-\nnational plan", "an international\nplan"],
    ["keeps punctuation with the word", "(inter-\nnational), then", "(international),\nthen"],
    ["leaves no empty line behind", "a long adjust-\nment\nfollows", "a long adjustment\nfollows"],
    ["joins at several line ends in a row", "the adjust-\nment recom-\nmended here", "the adjustment\nrecommended\nhere"],
    ["reads a soft hyphen as a split", "Straßen\u00ad\nbahn fährt", "Straßenbahn\nfährt"],
    ["keeps the hyphen the document uses elsewhere", "a well-known pier, a well-\nknown bridge", "a well-known pier, a well-known\nbridge"],
    ["keeps the hyphen between two words the document uses", "a prize for winning, a prize-\nwinning pier", "a prize for winning, a prize-winning\npier"],
    ["finds the document's spelling whatever its capitals", "a non-iOS app, a non-\niOS phone", "a non-iOS app, a non-iOS\nphone"],
    ["keeps the hyphen after self", "their self-\ndetermination grew", "their self-determination\ngrew"],
    ["joins two words when the document has the whole word", "some times, sometimes, some-\ntimes not", "some times, sometimes, sometimes\nnot"],
    ["does not take the split word's own ending for a word", "to develop it, develop-\ners met", "to develop it, developers\nmet"],
    ["joins a two-letter start that is also a word", "to be the cause, be-\ncause of", "to be the cause, because\nof"],
    ["joins an ending like \"to\" when the document has the whole word", "the photo, the pho-\nto is clear", "the photo, the photo\nis clear"],
    ["joins a possessive", "the govern-\nment’s proposal", "the government’s\nproposal"],
  ];
  for (const [name, text, expected] of joined) {
    it(name, () => expect(joinLineEndHyphens(text)).toBe(expected));
  }

  const untouched: [name: string, text: string][] = [
    ["a capital after the hyphen", "the Anglo-\nSaxon hoard"],
    ["numbers", "from 2019-\n2020 and A4-\nsized"],
    ["a shared ending", "short-\nand long-term plans"],
    ["a comparison", "short-\nvs. long-term and short-\nversus long-term"],
    ["a single letter", "an x-\nray image"],
    ["a word that already has a hyphen", "a state-of-\nthe-art pier"],
    ["a web address", "see example.com/pier-\nplans today"],
    ["a dash between words", "the pier -\nwhich closed"],
    ["a paragraph break", "the inter-\n\nnational plan"],
  ];
  for (const [name, text] of untouched) {
    it(`does not change ${name}`, () => expect(joinLineEndHyphens(text)).toBe(text));
  }
});
