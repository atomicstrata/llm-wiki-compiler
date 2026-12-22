/**
 * Preload-flag spelling for native Windows and POSIX hosts, and proof that a real child loads the module.
 *
 * `preloadFlag` takes the host platform so both spellings are checked on any machine: a Windows drive path
 * (backslashes are separators there) becomes the forward-slash form both runtimes accept, a POSIX literal
 * backslash stays refused, and whitespace, quotes and ambiguous Windows spellings are refused on both.
 * The last case spawns one real child with the flag built from this host's native path.
 */

import { readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "bun:test";
import { useTempRoot } from "./fixtures/temp-root.js";
import { deniedExecutables, executingRuntime, inheritedRuntimeOptions, preloadFlag, runtimeOptionsVariable, type ChildRuntime } from "./fixtures/child-guard-bootstrap.js";

const RUNTIMES: readonly ChildRuntime[] = ["node", "bun"];
const REFUSED = /child guard bootstrap/;
const tempRoot = useTempRoot();

/** The flag each runtime must emit for the one preload module `C:/work/test/preload.ts`. */
function expectedWindowsFlag(runtime: ChildRuntime): string {
  return runtime === "node" ? "--import=file:///C:/work/test/preload.ts" : "--preload=C:/work/test/preload.ts";
}

describe("preloadFlag on Windows", () => {
  it("accepts native drive paths in backslash, mixed and forward-slash spellings", () => {
    for (const runtime of RUNTIMES) {
      for (const native of ["C:\\work/test/preload.ts", "C:\\work\\test\\preload.ts", "C:/work/test/preload.ts"]) {
        expect(preloadFlag(runtime, native, "win32")).toBe(expectedWindowsFlag(runtime));
      }
    }
  });

  it("accepts a file: URL for a drive path", () => {
    for (const runtime of RUNTIMES) expect(preloadFlag(runtime, "file:///C:/work/test/preload.ts", "win32")).toBe(expectedWindowsFlag(runtime));
  });

  it("still refuses whitespace, quotes and ambiguous spellings", () => {
    const unsafe = ["C:\\my work\\p.ts", "C:\\a\"b\\p.ts", "C:\\a'b\\p.ts", "C:p.ts", "\\work\\p.ts", "/work/p.ts", "\\\\server\\share\\p.ts", "work\\p.ts"];
    for (const runtime of RUNTIMES) {
      for (const bad of unsafe) expect(() => preloadFlag(runtime, bad, "win32")).toThrow(REFUSED);
      expect(() => preloadFlag(runtime, "file://server/share/p.ts", "win32")).toThrow();
    }
  });
});

describe("preloadFlag on POSIX", () => {
  it("keeps refusing a literal backslash and a Windows drive spelling", () => {
    for (const runtime of RUNTIMES) {
      for (const bad of ["/tmp/a\\b.mjs", "C:\\work\\p.ts", "C:/work/p.ts"]) expect(() => preloadFlag(runtime, bad, "linux")).toThrow(REFUSED);
    }
  });
});

describe("a real child", () => {
  it("loads the module named by the flag built from this host's native path", async () => {
    const root = tempRoot.dir;
    const marker = path.join(root, "marker.txt");
    const preload = path.join(root, "preload.mjs");
    await writeFile(preload, `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "loaded");\n`, "utf8");
    const runtime = executingRuntime();
    // The native spelling of this host: backslashes on Windows, slashes elsewhere.
    const env = { ...process.env, [runtimeOptionsVariable(runtime)]: inheritedRuntimeOptions(runtime, preloadFlag(runtime, preload)) };
    const child = spawnSync(process.execPath, ["-e", "0"], { env, encoding: "utf8" });
    expect(child.status).toBe(0);
    expect(await readFile(marker, "utf8")).toBe("loaded");
  });
});

describe("deniedExecutables", () => {
  const present = new Set(["D:\\bun\\bun.exe", "E:\\node\\node.exe", "/usr/bin/node", "/opt/bun"]);
  const exists = (file: string): boolean => present.has(file);

  it("passes a valid Windows list through verbatim, splitting only where a drive starts the next entry", () => {
    for (const list of ["D:\\bun\\bun.exe", "D:\\bun\\bun.exe:E:\\node\\node.exe"]) expect(deniedExecutables(list, "win32", exists)).toBe(list);
  });

  it("refuses an invalid Windows list rather than dropping entries", () => {
    const bad = ["", "D:\\missing.exe", "D:\\bun\\bun.exe:", "D:\\bun\\bun.exe:E:\\gone.exe", "D:\\bun\\bun.exe:/usr/bin/node", "\\bun\\bun.exe", "D:bun.exe", "bun.exe"];
    for (const list of bad) expect(() => deniedExecutables(list, "win32", exists)).toThrow(REFUSED);
    expect(() => deniedExecutables(undefined, "win32", exists)).toThrow(REFUSED);
  });

  it("rejects any colon after the drive even when every path exists", () => {
    const always = (): boolean => true;
    for (const list of ["D:\\bun\\bun.exe:", "D:\\bun\\bun.exe:stream", "D:\\bun\\bun.exe:E:\\x.exe:", "D:\\a:b\\bun.exe"]) {
      expect(() => deniedExecutables(list, "win32", always)).toThrow(REFUSED);
    }
    expect(deniedExecutables("D:\\bun\\bun.exe:E:\\node\\node.exe", "win32", always)).toBe("D:\\bun\\bun.exe:E:\\node\\node.exe");
  });

  it("rejects this host's real executable with a trailing colon", () => {
    expect(() => deniedExecutables(`${process.execPath}:`)).toThrow(REFUSED);
  });

  it("keeps the POSIX colon contract", () => {
    expect(deniedExecutables("/usr/bin/node:/opt/bun", "linux", exists)).toBe("/usr/bin/node:/opt/bun");
    for (const list of ["", "/usr/bin/node:", "/usr/bin/node:/gone", "node", "D:\\bun\\bun.exe"]) expect(() => deniedExecutables(list, "linux", exists)).toThrow(REFUSED);
  });

  it("accepts this host's real executable path, as a native run configures it", () => {
    expect(deniedExecutables(process.execPath)).toBe(process.execPath);
  });
});
