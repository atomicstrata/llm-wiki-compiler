/** The access UI preserves physical source lines and never treats artifact text as HTML. */
import { beforeEach, describe, it, expect } from "bun:test";
import { stubGlobal } from "./stubs.js";
import { useViewerDocument } from "./fixtures/viewer-document.js";
import { renderSourceDetail, decorateArtifactRefs } from "../src/viewer/assets/viewer-access-detail.js";

describe("access detail UI", () => {
  let main: HTMLElement;
  const context = useViewerDocument();
  beforeEach(() => { main = context.main; });
  it("highlights physical cited lines while retaining the raw source header", async () => {
    stubGlobal("fetch", async (url: string) => url.endsWith("/content")
      ? new Response("---\ntitle: Paper\n---\n<script>untrusted</script>")
      : Response.json({ title: "Paper", health: "ok", contentAccess: "available" }));
    await renderSourceDetail(main, { filename: "paper.md", start: 4, end: 4 });
    expect(main.querySelector("mark")?.textContent).toContain("4  <script>untrusted</script>");
    expect(main.querySelector("script")).toBeNull();
    expect(main.textContent).toContain("1  ---");
  });
  it("names the PDF page of the cited lines, and only for a PDF", async () => {
    const body = "---\ntitle: Report\n---\n\nFirst page.\n\n-- 1 of 2 --\n\nSecond page.\n\n-- 2 of 2 --\n";
    for (const [sourceType, shown] of [["pdf", "The marked lines come from page 2 of 2 in the PDF file."], ["file", undefined]] as const) {
      stubGlobal("fetch", async (url: string) => url.endsWith("/content")
        ? new Response(body) : Response.json({ title: "Report", sourceType, health: "ok", contentAccess: "available" }));
      await renderSourceDetail(main, { filename: "report.md", start: 9, end: 9 });
      expect(main.querySelector("mark")?.textContent).toBe("9  Second page.\n");
      expect(main.querySelector(".source-pages")?.textContent).toBe(shown);
    }
  });
  it.each([
    [4, 4, "The marked lines come from the sheet “Costs”."],
    [5, 5, "The marked lines come from row 3 of the sheet “Costs”."],
    [4, 6, "The marked lines come from rows 3 to 4 of the sheet “Costs”."],
    [6, 8, "The marked lines come from the sheets “Costs” to “Staff”."],
  ])("names the sheet and rows of lines %d to %d of a spreadsheet", async (start, end, shown) => {
    const body = "---\nformat: xlsx\n---\n## Sheet: Costs\n| 3 | Steel |\n| 4 | Wood |\n\n## Sheet: Staff\n| 1 | Ann |\n";
    stubGlobal("fetch", async (url: string) => url.endsWith("/content")
      ? new Response(body) : Response.json({ title: "Budget", sourceType: "file", health: "ok", contentAccess: "available" }));
    await renderSourceDetail(main, { filename: "budget.md", start, end });
    expect(main.querySelector(".source-pages")?.textContent).toBe(shown);
  });
  it.each([
    ["a PDF at the cited page", { isPdf: true, present: true }, "Open the original PDF at page 2", "/api/source/report.md/original?revision=r1#page=2", "_blank"],
    ["any other file as a download", { isPdf: false, present: true }, "Download the original file", "/api/source/report.md/original?revision=r1", ""],
    ["nothing when the copy is gone", { isPdf: true, present: false }, "The original file was kept, but it is no longer in the project.", undefined, undefined],
  ] as const)("offers %s", async (_case, original, text, href, target) => {
    const body = "one\n-- 1 of 2 --\ntwo\n-- 2 of 2 --\n";
    const headers = { "X-Source-Revision": "r1" };
    stubGlobal("fetch", async (url: string) => url.endsWith("/content")
      ? new Response(body, { headers }) : Response.json({ title: "Report", sourceType: "pdf", health: "ok", contentAccess: "available", original }, { headers }));
    await renderSourceDetail(main, { filename: "report.md", start: 3, end: 3 });
    const line = main.querySelector(".source-original");
    expect(line?.textContent).toBe(text);
    expect(line?.querySelector("a")?.getAttribute("href")).toBe(href as string);
    expect(line?.querySelector("a")?.target).toBe(target as string);
  });
  it("does not request source bytes when metadata reports a nonloopback binding", async () => {
    const requests: string[] = [];
    stubGlobal("fetch", async (url: string) => {
      requests.push(url);
      return Response.json({ title: "Paper", health: "ok", contentAccess: "loopback-only" });
    });
    await renderSourceDetail(main, { filename: "paper.md" });
    expect(requests).toEqual(["/api/source/paper.md"]);
    expect(main.textContent).toContain("localhost");
  });
  it("replaces an unresolved artifact with health and safe preview controls", async () => {
    main.innerHTML = '<dd><span class="entity-field-ref">report/a@sha256:abc</span><span class="entity-field-unresolved">Unresolved</span></dd>';
    stubGlobal("fetch", async () => Response.json({ health: "ok", fileName: "report.txt", contentAccess: "available", manifest: { bytes: 10 } }));
    await decorateArtifactRefs(main, {});
    expect(main.querySelector(".entity-field-unresolved")).toBeNull();
    expect(main.textContent).toContain("report.txt");
    expect(main.querySelector("button")?.textContent).toBe("Preview");
    expect(main.querySelector("a")?.href).toContain("download=1");
  });
  it("labels bounded verification and leaves excess references explicitly unverified", async () => {
    main.innerHTML = '<section data-entity-context></section>' + '<dd><span class="entity-field-ref">ref</span></dd>'.repeat(101);
    stubGlobal("fetch", async () => Response.json({ health: "artifact-dangling", contentAccess: "available" }));
    await decorateArtifactRefs(main, {});
    expect(main.querySelectorAll(".artifact-detail")).toHaveLength(100);
    expect(main.querySelector(".artifact-limit")?.textContent).toContain("100 of 101");
    expect(main.querySelector("button")).toBeNull();
  });
  it("links a recorded web origin but leaves unsafe locators inert", async () => {
    for (const locator of ["https://example.org/paper", "javascript:alert(1)"]) {
      stubGlobal("fetch", async () => Response.json({ title: "Paper", health: "ok", contentAccess: "loopback-only", locator }));
      await renderSourceDetail(main, { filename: "paper.md" });
      expect(main.querySelectorAll(".source-locator")).toHaveLength(locator.startsWith("https:") ? 1 : 0);
    }
  });
  it("states that no artifacts are attached only within typed entity context", async () => {
    await decorateArtifactRefs(main, {});
    expect(main.textContent).toBe("");
    main.innerHTML = '<section data-entity-context></section>';
    await decorateArtifactRefs(main, {});
    expect(main.textContent).toBe("No files attached.");
  });
});
