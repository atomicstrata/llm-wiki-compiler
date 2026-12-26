/**
 * `llmwiki attest <page>` — register a caller's attestation that an authored
 * concept page was written from exact source versions.
 *
 * Thin wrapper over `attestPageSources`, the same operation the SDK exposes as
 * `wiki.attestPageSources()`. The caller supplies the page hash and one
 * `file=sha256` pair per source; any missing or mismatched reference refuses
 * the whole registration and exits 1. Credential-free: no LLM is involved.
 */

import { attestPageSources, AttestationRefusedError, type AttestedSourceRef } from "../sources/attest.js";
import * as output from "../utils/output.js";

/** CLI-supplied options for `llmwiki attest`. */
export interface AttestCommandOptions {
  /** SHA-256 of the authored page file. */
  pageHash: string;
  /** Repeated `file=sha256` pairs, one per attested source. */
  source: string[];
  /** Optional label for who or what is attesting. */
  attestedBy?: string;
  /** Emit the result as JSON on stdout. */
  json?: boolean;
}

/** Split one `file=sha256` argument; the hash is everything after the LAST `=`. */
function parseSourcePair(pair: string): AttestedSourceRef {
  const separator = pair.lastIndexOf("=");
  if (separator <= 0 || separator === pair.length - 1) {
    throw new AttestationRefusedError("invalid-request", `--source expects file=sha256, got "${pair}".`);
  }
  return { file: pair.slice(0, separator), hash: pair.slice(separator + 1) };
}

/**
 * Run the attest command against the current working directory.
 * @returns 0 when the attestation was recorded, 1 when it was refused.
 */
export async function attestCommand(page: string, options: AttestCommandOptions): Promise<number> {
  try {
    const result = await attestPageSources(process.cwd(), {
      page,
      pageHash: options.pageHash,
      sources: options.source.map(parseSourcePair),
      ...(options.attestedBy !== undefined ? { attestedBy: options.attestedBy } : {}),
    });
    if (options.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }
    output.status("✓", output.success(
      `Attested ${result.pagePath} against ${result.sources.length} source(s) — a caller declaration, not a certification.`,
    ));
    return 0;
  } catch (err) {
    if (!(err instanceof AttestationRefusedError)) throw err;
    output.status("✗", output.error(`Attestation refused (${err.reason}): ${err.message}`));
    return 1;
  }
}
