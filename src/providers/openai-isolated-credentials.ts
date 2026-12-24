/**
 * Client options that make an OpenAI SDK client use only the credential it was
 * given. The SDK otherwise reads `OPENAI_CUSTOM_HEADERS`, `OPENAI_ADMIN_KEY`,
 * `OPENAI_ORG_ID` and `OPENAI_PROJECT_ID` from the process environment, which
 * belong to the writing provider and must not reach a separate endpoint.
 */

/** Explicit constructor options that override every SDK environment default. */
export function isolatedCredentialOptions(apiKey: string) {
  const defaultHeaders: Record<string, string | null> = {};
  for (const line of (process.env.OPENAI_CUSTOM_HEADERS ?? "").split("\n")) {
    const colon = line.indexOf(":");
    if (colon >= 0) defaultHeaders[line.slice(0, colon).trim().toLowerCase()] = null;
  }
  // Names are lower-cased first so a mixed-case removal cannot erase the key set last.
  defaultHeaders.authorization = `Bearer ${apiKey}`;
  return { defaultHeaders, organization: null, project: null, adminAPIKey: null };
}
