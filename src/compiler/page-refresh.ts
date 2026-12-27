/**
 * New metadata for a page whose text stays, without a model call.
 *
 * A page's summary and tags come from extraction, which sees the wiki index, so
 * they may repeat what a source removed since then said. A source that shared a
 * page with the removed one loses that text from its saved extraction (see
 * `withoutSavedText`); its other pages, which the removal does not rebuild, lose
 * it here. The page then goes through the same review and write as any other.
 */

import { sha256Text } from "../connectors/hash.js";
import { withFrontmatterFields } from "../utils/frontmatter-fields.js";
import { parseFrontmatter } from "../utils/markdown.js";
import { recordTime } from "../utils/record-time.js";
import type { CompileAccess } from "./compile-access.js";
import type { RenderedPage } from "./page-renderer.js";
import { openingSentence } from "./page-summary.js";
import type { MergedConcept } from "./types.js";

/**
 * The page of `entry` with its opening sentence as its summary and, of its own
 * tags, those `entry.refresh` lists. `undefined` when there is no page to
 * change: it is gone, or it has no readable frontmatter.
 */
export async function refreshPageMetadata(access: CompileAccess, entry: MergedConcept): Promise<RenderedPage | undefined> {
  const existing = await access.readConceptPage(entry.slug, false);
  const { meta, body } = parseFrontmatter(existing);
  const tags = Array.isArray(meta.tags) ? meta.tags.filter((tag) => entry.refresh?.includes(tag)) : [];
  const content = withFrontmatterFields(existing, { summary: openingSentence(body), tags, updatedAt: recordTime() });
  return content === undefined ? undefined : { content, target: { expectedTargetHash: sha256Text(existing) } };
}
