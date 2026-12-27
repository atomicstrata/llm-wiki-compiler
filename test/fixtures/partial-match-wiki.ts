/**
 * Shared fixture for the context partial-match fallback tests.
 *
 * A small compiled-looking wiki in which natural-language questions contain
 * stop words and punctuation, so the strict every-token search matches
 * nothing, plus a list of questions the wiki does not cover. The controls
 * include ones that share common words with the wiki ("median wage",
 * "fastest", "sector") so a floor on shared words is exercised.
 */

import { mkdir } from "fs/promises";
import path from "path";
import { CONCEPTS_DIR } from "../../src/utils/constants.js";
import { writePage } from "./write-page.js";

interface PartialMatchPage {
  slug: string;
  title: string;
  body: string;
}

const PAGES: PartialMatchPage[] = [
  {
    slug: "median-annual-pay-for-software-developers",
    title: "Median Annual Pay for Software Developers",
    body: "The median annual wage for software developers was $135,980 in May 2025.^[software-developers.md:40]\n\nThe median hourly wage was $64.44.",
  },
  {
    slug: "job-outlook-for-systems-analysts",
    title: "Job Outlook for Systems Analysts",
    body: "Employment of computer systems analysts is projected to grow 9 percent from 2025 to 2035, faster than the average for all occupations.^[systems-analysts.md:12]",
  },
  {
    slug: "utilities-sector-growth",
    title: "Utilities Sector Growth",
    body: "The utilities sector is projected to see the fastest job growth among major sectors, at 9.8 percent through 2035.^[projections.md:240-247]",
  },
  {
    slug: "education-requirements",
    title: "Education Requirements",
    body: "Research scientists typically need a master's degree in computer science.^[research-scientists.md:30]",
  },
  {
    slug: "work-environment",
    title: "Work Environment",
    body: "Most software developers work in offices and some may work from home.",
  },
];

/** A question whose terms are spread over one page, and the page it should find. */
export const QUESTIONS: Array<{ question: string; pageId: string }> = [
  { question: "What was the median annual wage for software developers in May 2025?", pageId: "concepts/median-annual-pay-for-software-developers" },
  { question: "How fast will employment of computer systems analysts grow?", pageId: "concepts/job-outlook-for-systems-analysts" },
  { question: "Which sector will have the fastest job growth?", pageId: "concepts/utilities-sector-growth" },
];

/** Questions the wiki does not cover; none may return a page. Several share a common word with it. */
export const UNRELATED_CONTROLS: string[] = [
  "What is the boiling point of tungsten?",
  "Who won the 1998 World Cup?",
  "How do I bake sourdough bread at home?",
  "What is the median wage of astronauts on Mars?",
  "Which sector has the fastest growing penguin population?",
  "How many software licences does the moon require?",
  "What is the employment history of Napoleon?",
  "Is a master's degree in medieval poetry required?",
  "What was the projected rainfall in Peru in 2035?",
  "Which computer built the first cathedral?",
  "What is the average annual salary of a deep sea fisherman?",
  "Where do systems of government come from?",
];

/** Write the concept pages under `root/wiki/concepts`. */
export async function seedPartialMatchWiki(root: string): Promise<void> {
  const dir = path.join(root, CONCEPTS_DIR);
  await mkdir(dir, { recursive: true });
  for (const page of PAGES) {
    await writePage(dir, page.slug, { title: page.title, summary: "" }, page.body);
  }
}
