/**
 * @file test/ingest-web-redirect-access.test.ts
 * @description Redirect link base and access-prompt rejection for web ingestion.
 *
 * Regressions from the Wisdom native-ingestion baseline (2026-10-24):
 *
 * - A docs page redirected from fly.io to docs.fly.io kept relative links
 *   resolved against the requested host, because the DOM was built with the
 *   requested URL. Links must resolve against the final response URL, while the
 *   requested URL remains the source identity.
 * - An X post was "extracted" as a ~1.2k-character login/sign-up shell with
 *   the post text absent. A page that is only such a prompt is now rejected;
 *   long articles that merely mention logging in must still be ingested.
 *
 * Pages are synthetic reproductions of the observed structures, served locally.
 */

import { describe, it, expect, afterEach } from "bun:test";
import ingestWeb from "../src/ingest/web.js";
import { serveRoutes } from "./fixtures/web-ingest-server.js";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => { while (closers.length) await closers.pop()!(); });

const DOCS_PAGE = `<!doctype html><html><head><title>Custom domains</title></head><body><main><article>
<h1>Custom domains</h1><p>Point your domain at the app, then validate the certificate before
traffic arrives. The steps below cover DNS records and certificate validation in detail.</p>
<p>See the <a href="../networking">networking overview</a> and
<a href="/networking/understanding-cloudflare">Cloudflare notes</a> for related reading.</p>
</article></main></body></html>`;

const LOGIN_SHELL = `<!doctype html><html><head><title>Someone on X</title></head><body><main>
<h2>Log in or sign up for X</h2><p>See what's happening and join the conversation</p>
<p><a href="/i/flow/signup">Continue with phone</a></p><p>or</p>
<p><a href="/i/flow/login">Log in with username or email</a></p>
<h2>Relevant people</h2><p><a href="/someone">Someone</a> builds things.</p>
</main></body></html>`;

/** A long, genuine article that discusses logging in and signing up. */
function articleAboutLogins(): string {
  const prose = Array.from({ length: 12 }, (_, i) =>
    `<p>Section ${i}: when users log in or sign up, the product should continue with email or Google ` +
    `without surprising them, and designers should test both flows with real accounts and support staff.</p>`).join("");
  return `<!doctype html><html><head><title>Designing login flows</title></head><body><article>` +
    `<h1>Designing login flows</h1>${prose}</article></body></html>`;
}

describe("relative links resolve against the final URL after a redirect", () => {
  it("rewrites links onto the redirect target's host and records the final URL", async () => {
    const redirect = { status: 301, headers: { location: "" }, body: "" };
    const server = await serveRoutes({
      "/docs/networking/custom-domain/": redirect,
      "/networking/custom-domain": { headers: { "content-type": "text/html" }, body: DOCS_PAGE },
    });
    closers.push(server.close);
    const { hostBase } = server;
    // Routes are read per request, so the target can name the port chosen at listen time.
    // It points at the other host name for the same socket: a cross-host redirect.
    redirect.headers.location = `${hostBase}/networking/custom-domain`;
    const result = await ingestWeb(`${server.ipBase}/docs/networking/custom-domain/`, [server.ipBase, hostBase]);
    expect(result.meta.retrieval.finalUrl).toBe(`${hostBase}/networking/custom-domain`);
    expect(result.content).toContain(`(${hostBase}/networking)`);
    expect(result.content).toContain(`(${hostBase}/networking/understanding-cloudflare)`);
    expect(result.content).not.toContain(server.ipBase);
  });
});

describe("pages that are only a login/sign-up prompt are rejected", () => {
  it("rejects a short login shell with an actionable access-prompt error", async () => {
    const server = await serveRoutes({ "/post/1": { headers: { "content-type": "text/html" }, body: LOGIN_SHELL } });
    closers.push(server.close);
    await expect(ingestWeb(`${server.ipBase}/post/1`, [server.ipBase])).rejects.toThrow(/Access prompt instead of content/);
  });

  it("keeps a short help page that explains signing in and signing up", async () => {
    const help = `<!doctype html><html><head><title>Account help</title></head><body><article><h1>Account help</h1>` +
      `<h2>Sign in</h2><p>To sign in, open the app, choose the account menu and enter the email address you registered with.</p>` +
      `<h2>Sign up</h2><p>To sign up, pick a plan, then continue with email or Google; we send a confirmation link within a minute.</p>` +
      `<p>If the link expires, request a new one from the same screen and check your spam folder first.</p></article></body></html>`;
    expect(help.replace(/<[^>]+>/g, "").length).toBeLessThan(1000);
    const server = await serveRoutes({ "/help/account": { headers: { "content-type": "text/html" }, body: help } });
    closers.push(server.close);
    const result = await ingestWeb(`${server.ipBase}/help/account`, [server.ipBase]);
    expect(result.content).toContain("To sign up, pick a plan, then continue with email or Google");
  });

});

describe("login/sign-up prompt detection keeps real content", () => {
  it("keeps the reviewer's minimal authored help page with Sign in / Sign up headings", async () => {
    const help = `<!doctype html><html><head><title>Account help</title></head><body><article><h1>Account help</h1>` +
      `<h2>Sign in</h2><p>Use a passkey to open your existing workspace.</p>` +
      `<h2>Sign up</h2><p>Verify your email to create a workspace and invite a collaborator.</p></article></body></html>`;
    const server = await serveRoutes({ "/help/minimal": { headers: { "content-type": "text/html" }, body: help } });
    closers.push(server.close);
    const result = await ingestWeb(`${server.ipBase}/help/minimal`, [server.ipBase]);
    expect(result.content).toContain("Use a passkey to open your existing workspace.");
  });

  it("keeps a short article surrounded by several login/sign-up controls", async () => {
    const controls = ["Log in to comment", "Sign up for the newsletter", "Continue with Google", "Create an account to save articles"]
      .map((label) => `<p><a href="/account">${label}</a></p>`).join("");
    const prose = "The council approved the new library budget on Tuesday after a long public hearing with residents. " +
      "Funding covers extended weekend hours, two new branch librarians and a repair fund for the old reading room roof. " +
      "Construction starts in spring, and the reading room will reopen before the autumn term begins next year.";
    const page = `<!doctype html><html><head><title>Library budget</title></head><body><article><h1>Library budget</h1>` +
      `<p>${prose}</p>${controls}</article></body></html>`;
    const server = await serveRoutes({ "/news/library": { headers: { "content-type": "text/html" }, body: page } });
    closers.push(server.close);
    const result = await ingestWeb(`${server.ipBase}/news/library`, [server.ipBase]);
    expect(result.content).toContain("repair fund for the old reading room roof");
  });

  it("keeps a long article that mentions logging in and signing up", async () => {
    const server = await serveRoutes({ "/blog/logins": { headers: { "content-type": "text/html" }, body: articleAboutLogins() } });
    closers.push(server.close);
    const result = await ingestWeb(`${server.ipBase}/blog/logins`, [server.ipBase]);
    expect(result.title).toBe("Designing login flows");
    expect(result.content).toContain("Section 11: when users log in or sign up");
  });
});
