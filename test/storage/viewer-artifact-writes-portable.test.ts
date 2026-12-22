/**
 * @file test/storage/viewer-artifact-writes-portable.test.ts
 * @description `writeDerivedArtifact` on a runtime WITHOUT `O_NOFOLLOW` (the Windows shape: simulated on any host by
 * hiding the flag and reporting `win32`, real on native Windows). There the exclusive create never opens the
 * destination by name, so the POSIX spies on `writeFile` see nothing; the real sequence is pinned here from the
 * operations that actually run: `mkdir` of the parent, then `open(<destination>.<hex>.new, "wx")`, then
 * `link(sibling, destination)`, then `unlink(sibling)`. A raw error keeps its identity from whichever of those
 * operations raised it (EACCES at the sibling open: no link, nothing created; EACCES at the link: the sibling is
 * removed), a failed `mkdir` reaches no `open` or `link`, and an occupied destination (a directory or a dangling
 * link) is reported as skipped and left exactly as it was. Hard links need NTFS (nodejs/node#65817 reports exFAT
 * failing with a misleading EISDIR), which a simulation cannot show; it proves the mechanism, not the filesystem.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { mkdir, readdir, readFile, readlink, stat, symlink } from "node:fs/promises";
import path from "node:path";
import { allocateOwnedScratch, type OwnedScratch } from "../fixtures/owned-scratch.js";
import { missingFlagsFs, setNoFollowFlagsMissing } from "../fixtures/missing-nofollow-flags.js";

const spies = { mkdir: vi.fn(), writeFile: vi.fn(), open: vi.fn(), link: vi.fn(), unlink: vi.fn() };
const realFsPromises = { ...(await import("node:fs/promises")) };
const forwarding = () => {
  for (const name of Object.keys(spies) as Array<keyof typeof spies>) spies[name].mockImplementation(realFsPromises[name] as never);
  return { ...realFsPromises, ...spies };
};
vi.mock("node:fs", () => missingFlagsFs());
vi.mock("node:fs/promises", forwarding);
vi.mock("fs/promises", forwarding);

import { writeDerivedArtifact } from "../../src/viewer/navigation-write.js";

const BODY = '{\n  "name": "Zoë — café ✓ 理"\n}\n';
const ARTIFACT = ".obsidian/graph.json";
const SKIPPED = { file: ARTIFACT, outcome: "skipped-existing" };
let scratch: OwnedScratch | undefined;
const dirOf = (): string => (scratch as OwnedScratch).dir;
const at = (name: string): string => path.join(dirOf(), name);
const coded = (code: string): Error => Object.assign(new Error(`planted ${code}`), { code });
const order = (spy: typeof spies.mkdir): number => spy.mock.invocationCallOrder[0]!;

beforeEach(async () => {
  scratch = undefined;
  scratch = await allocateOwnedScratch("llmwiki-viewer-portable-");
  for (const name of Object.keys(spies) as Array<keyof typeof spies>) { spies[name].mockReset(); spies[name].mockImplementation(realFsPromises[name] as never); }
  setNoFollowFlagsMissing(true, "win32");
});
afterEach(async () => {
  setNoFollowFlagsMissing(false);
  await scratch?.remove();
});

describe("writeDerivedArtifact without O_NOFOLLOW", () => {
  it("makes the parent, opens a sibling exclusively, links it to the destination, then removes it", async () => {
    expect(await writeDerivedArtifact(dirOf(), ARTIFACT, BODY)).toEqual({ file: ARTIFACT, outcome: "created" });
    const destination = at(ARTIFACT);
    expect(spies.mkdir.mock.calls).toEqual([[at(".obsidian"), { recursive: true }]]);
    const [sibling, flag] = spies.open.mock.calls[0] as [string, string];
    expect([flag, spies.open.mock.calls.length]).toEqual(["wx", 1]);
    expect(sibling).toMatch(new RegExp(`^${destination.replace(/[.\\/]/g, "\\$&")}\\.[0-9a-f]{16}\\.new$`));
    expect(spies.link.mock.calls).toEqual([[sibling, destination]]);
    expect(spies.unlink.mock.calls).toEqual([[sibling]]);
    expect(spies.writeFile).not.toHaveBeenCalled();
    const sequence = [spies.mkdir, spies.open, spies.link, spies.unlink].map(order);
    expect(sequence).toEqual([...sequence].sort((a, b) => a - b));
    expect((await readFile(destination)).equals(Buffer.from(BODY, "utf8"))).toBe(true);
    expect(await readdir(at(".obsidian"))).toEqual(["graph.json"]);
  });

  it("rethrows the very error the sibling open raised, links nothing and leaves nothing", async () => {
    const error = coded("EACCES");
    spies.open.mockRejectedValueOnce(error);
    await expect(writeDerivedArtifact(dirOf(), ARTIFACT, BODY)).rejects.toBe(error);
    expect([spies.link.mock.calls.length, spies.unlink.mock.calls.length]).toEqual([0, 0]);
    expect(await readdir(at(".obsidian"))).toEqual([]);
  });

  it("rethrows the very error the link raised, and removes the sibling it had made", async () => {
    const error = coded("EACCES");
    spies.link.mockRejectedValueOnce(error);
    await expect(writeDerivedArtifact(dirOf(), ARTIFACT, BODY)).rejects.toBe(error);
    expect(spies.unlink.mock.calls).toEqual([[(spies.open.mock.calls[0] as [string])[0]]]);
    expect(await readdir(at(".obsidian"))).toEqual([]);
  });

  it("reaches no open and no link when the parent cannot be made", async () => {
    const error = coded("EACCES");
    spies.mkdir.mockRejectedValueOnce(error);
    await expect(writeDerivedArtifact(dirOf(), ARTIFACT, BODY)).rejects.toBe(error);
    expect([spies.open, spies.link, spies.unlink, spies.writeFile].map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0, 0]);
  });

  it("reports a directory or a dangling link at the destination as skipped, and leaves each as it was", async () => {
    await mkdir(at("dir/.obsidian/graph.json"), { recursive: true });
    expect(await writeDerivedArtifact(at("dir"), ARTIFACT, BODY)).toEqual(SKIPPED);
    expect((await stat(at("dir/.obsidian/graph.json"))).isDirectory()).toBe(true);
    await mkdir(at("lnk/.obsidian"), { recursive: true });
    await symlink("no-such-target.json", at("lnk/.obsidian/graph.json"));
    expect(await writeDerivedArtifact(at("lnk"), ARTIFACT, BODY)).toEqual(SKIPPED);
    expect(await readlink(at("lnk/.obsidian/graph.json"))).toBe("no-such-target.json");
    expect(await readdir(at("lnk/.obsidian"))).toEqual(["graph.json"]);
  });
});
