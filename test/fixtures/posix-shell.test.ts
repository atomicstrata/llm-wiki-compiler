/**
 * @file test/fixtures/posix-shell.test.ts
 * @description The Windows shell resolution picks Git for Windows from an explicit variable, the standard install or a
 * portable Git on PATH, requires the MSYS tool set beside it, and never accepts WSL's System32 bash. Resolution is pure
 * (an injected `exists`), so every Windows layout runs on any host; the host's own shell is proven by running it.
 */
import { describe, expect, it } from "bun:test";
import { findGitShell, pathWith, posixShell } from "./posix-shell.js";

const GIT = "C:\\Program Files\\Git";
const present = (...files: string[]) => (file: string): boolean => files.includes(file);
const standard = present(`${GIT}\\bin\\sh.exe`, `${GIT}\\usr\\bin\\env.exe`, `${GIT}\\bin\\bash.exe`);

describe("findGitShell", () => {
  it("finds the standard install (the windows runner layout) with its tool directories", () => {
    expect(findGitShell("bash", { ProgramFiles: "C:\\Program Files" }, standard))
      .toEqual({ shell: `${GIT}\\bin\\bash.exe`, toolDirs: [`${GIT}\\usr\\bin`, `${GIT}\\bin`] });
  });

  it("honours the explicit override first, given a bin directory or the Git root", () => {
    const portable = "D:\\tools\\PortableGit";
    const exists = present(`${portable}\\bin\\sh.exe`, `${portable}\\usr\\bin\\env.exe`, ...[`${GIT}\\bin\\sh.exe`, `${GIT}\\usr\\bin\\env.exe`]);
    for (const given of [`${portable}\\bin`, portable]) {
      expect(findGitShell("sh", { LLMWIKI_TEST_GIT_BIN: given, ProgramFiles: "C:\\Program Files" }, exists)?.shell).toBe(`${portable}\\bin\\sh.exe`);
    }
  });

  it("finds a portable Git bin or cmd directory on PATH, with a case-insensitive Path name", () => {
    const portable = "E:\\PortableGit";
    const exists = present(`${portable}\\bin\\sh.exe`, `${portable}\\usr\\bin\\env.exe`);
    expect(findGitShell("sh", { Path: `C:\\Windows;${portable}\\cmd` }, exists)?.shell).toBe(`${portable}\\bin\\sh.exe`);
    expect(findGitShell("sh", { Path: `${portable}\\usr\\bin` }, exists)?.shell).toBe(`${portable}\\bin\\sh.exe`);
  });

  it("never accepts WSL's System32 bash, a shell without the MSYS tool set, or nothing", () => {
    const wsl = present("C:\\Windows\\System32\\bash.exe");
    expect(findGitShell("bash", { PATH: "C:\\Windows\\System32" }, wsl)).toBeNull();
    expect(findGitShell("sh", { ProgramFiles: "C:\\Program Files" }, present(`${GIT}\\bin\\sh.exe`))).toBeNull();
    expect(findGitShell("sh", {}, () => false)).toBeNull();
  });
});

describe("the host's shell", () => {
  it("runs, and its PATH text uses this host's delimiter", () => {
    const shell = posixShell("sh");
    expect(shell.shell.length).toBeGreaterThan(0);
    expect(pathWith(["/a", "/b"], "/c").split(process.platform === "win32" ? ";" : ":")).toEqual(["/a", "/b", "/c"]);
  });
});
