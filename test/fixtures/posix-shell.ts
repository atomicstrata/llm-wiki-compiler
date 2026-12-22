/**
 * @file test/fixtures/posix-shell.ts
 * @description The POSIX shell the shell-proof tests run, resolved the same way on every host and never skipped.
 *
 * POSIX hosts use `/bin/sh` (or `bash` on PATH). Windows has no `/bin/sh`, so the tests run the Git for Windows shell:
 * `<Git>\\bin\\sh.exe` / `bash.exe`, with `<Git>\\usr\\bin` supplying `env`, `mktemp`, `rm` and the rest of the MSYS tools
 * a script calls. GitHub's windows runners install Git at `C:\\Program Files\\Git` (runner-images: `gitbash.exe` is
 * `C:\\Program Files\\Git\\bin\\bash.exe`). The same runner image also lists `C:\\Windows\\System32\\bash.exe`, which is WSL,
 * a different system with different paths and NO shared environment, so it is never accepted: the resolved shell must
 * identify itself as MSYS (`uname -o`). A local machine points at its Git with `LLMWIKI_TEST_GIT_BIN` (a Git `bin`
 * directory or the Git root), or has a portable Git `bin`/`cmd` directory on PATH; absence is an ERROR naming that
 * variable, so a missing shell can never turn into a passing test.
 *
 * MSYS converts Windows paths in the environment and in arguments to POSIX form when it starts (a `;`-separated PATH
 * becomes `:`-separated; MSYS2 filesystem-paths documentation), so callers build PATH with `path.delimiter` from absolute
 * native directories and pass forward-slash paths inside scripts.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

/** A resolved shell and the directories of the tools its scripts call. */
export interface PosixShell { shell: string; toolDirs: string[] }

type Exists = (file: string) => boolean;
type Env = Readonly<Record<string, string | undefined>>;

/** `name` from `env`, ignoring case (Windows environment names are case-insensitive: `Path`, `PATH`). */
function envValue(env: Env, name: string): string | undefined {
  const key = Object.keys(env).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

/** The Git root a directory belongs to (`...\\Git\\bin`, `...\\Git\\cmd`, `...\\Git\\usr\\bin`, `...\\Git\\mingw64\\bin`), or the directory itself. */
function gitRootOf(directory: string): string {
  const win = path.win32;
  const trimmed = win.normalize(directory).replace(/[\\/]+$/u, "");
  const base = win.basename(trimmed).toLowerCase();
  const parent = win.dirname(trimmed);
  if (base === "bin" && ["usr", "mingw64", "mingw32"].includes(win.basename(parent).toLowerCase())) return win.dirname(parent);
  return base === "bin" || base === "cmd" ? parent : trimmed;
}

/** Candidate Git roots in priority order: the explicit override, the standard installs, then portable Git directories on PATH. */
function candidateRoots(env: Env): string[] {
  const roots: string[] = [];
  const explicit = envValue(env, "LLMWIKI_TEST_GIT_BIN");
  if (explicit !== undefined && explicit !== "") roots.push(gitRootOf(explicit));
  for (const variable of ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"]) {
    const base = envValue(env, variable);
    if (base !== undefined) roots.push(path.win32.join(base, "Git"));
  }
  const local = envValue(env, "LocalAppData");
  if (local !== undefined) roots.push(path.win32.join(local, "Programs", "Git"));
  const onPath = (envValue(env, "PATH") ?? "").split(";").filter((entry) => entry !== "" && !/\\(system32|windowsapps)\\?$/iu.test(entry));
  return [...roots, ...onPath.map(gitRootOf)];
}

/**
 * The Git for Windows shell `name` ("sh" or "bash") for `env`, or null. A root counts only when it has BOTH
 * `bin\\<name>.exe` and `usr\\bin\\env.exe` (the MSYS tool set); System32 and WindowsApps entries are skipped (WSL).
 */
export function findGitShell(name: "sh" | "bash", env: Env, exists: Exists): PosixShell | null {
  for (const root of new Set(candidateRoots(env))) {
    const shell = path.win32.join(root, "bin", `${name}.exe`);
    const tools = path.win32.join(root, "usr", "bin");
    if (exists(shell) && exists(path.win32.join(tools, "env.exe"))) return { shell, toolDirs: [tools, path.win32.join(root, "bin")] };
  }
  return null;
}

/** PATH text with `first` directories before `rest`, joined by this host's delimiter. */
export function pathWith(first: readonly string[], rest: string | undefined): string {
  return [...first, ...(rest === undefined || rest === "" ? [] : [rest])].join(path.delimiter);
}

const resolved = new Map<string, PosixShell>();

/**
 * The shell for this host, proven to run: `uname -o` must answer `Msys` on Windows (so never WSL) and the shell must
 * execute a trivial script. Throws, never skips, when none exists.
 */
export function posixShell(name: "sh" | "bash" = "sh"): PosixShell {
  const cached = resolved.get(name);
  if (cached !== undefined) return cached;
  const found: PosixShell | null = process.platform === "win32"
    ? findGitShell(name, process.env, existsSync)
    : { shell: name === "sh" ? "/bin/sh" : "bash", toolDirs: ["/usr/bin", "/bin"] };
  if (found === null) {
    throw new Error(`no Git for Windows ${name} was found: install Git for Windows, or set LLMWIKI_TEST_GIT_BIN to its bin directory (WSL's System32\\bash.exe is not accepted)`);
  }
  const answer = execFileSync(found.shell, ["-c", "uname -o; echo ready"], { encoding: "utf8", env: { ...process.env, PATH: pathWith(found.toolDirs, process.env.PATH) } });
  if (process.platform === "win32" && !/^Msys\s/u.test(answer)) throw new Error(`${found.shell} is not an MSYS shell (uname -o: ${answer.trim()})`);
  if (!answer.includes("ready")) throw new Error(`${found.shell} did not run a script`);
  resolved.set(name, found);
  return found;
}
