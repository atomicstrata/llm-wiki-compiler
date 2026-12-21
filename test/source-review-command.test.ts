/** Terminal snippets preserve argument boundaries without executing candidate text. */
import { it, expect } from "bun:test";
import { execFileSync } from "node:child_process";
// Browser module is plain JavaScript by design.
// @ts-expect-error No declaration file for the browser-only module.
import { reviewCommand } from "../src/viewer/assets/viewer-source-command.js";
import { pathWith, posixShell } from "./fixtures/posix-shell.js";

const root = "/tmp/a ' quoted $(echo bad) directory";
const id = "--help'; echo bad; '";

/**
 * The snippet is POSIX shell for a terminal paste, so the proof runs a real POSIX `sh`: `/bin/sh` on POSIX hosts and
 * the Git for Windows `sh` on Windows (posix-shell.ts resolves it, or throws: there is no conditional pass).
 */
it("quotes project directories and proposal IDs as single shell arguments, run by a real sh", () => {
  const { shell, toolDirs } = posixShell("sh");
  const command = reviewCommand(root, id);
  const script = 'cd() { printf "%s\\n" "$@"; }; llmwiki() { printf "%s\\n" "$@"; };\n' + command;
  const env = { PATH: pathWith(toolDirs, process.env.PATH), SystemRoot: process.env.SystemRoot }; // no inherited secrets
  expect(execFileSync(shell, ["-c", script], { encoding: "utf8", env }).split("\n"))
    .toEqual(["--", root, "review", "show", "--", id, ""]);
});

it("uses generation only when no proposal is selected and refuses control characters", () => {
  expect(reviewCommand("/tmp/project")).toBe("cd -- '/tmp/project' &&\nllmwiki compile --review");
  expect(reviewCommand(undefined, "id")).toBeNull();
  expect(reviewCommand("/tmp/a\npath", "id")).toBeNull();
  expect(reviewCommand("/tmp/path", "id\u001b")).toBeNull();
});
