/**
 * @file test/os-refused-change.test.ts
 * @description The refusal helper accepts an OS-refused rename only on Windows and only with a sharing or
 * permission code, so a POSIX failure or an unrelated error can never pass as "the OS refused the swap".
 */
import { afterEach, describe, expect, it } from "bun:test";
import { attemptRefusableChange } from "./fixtures/os-refused-change.js";

const realPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;
const pin = (platform: string): void => { Object.defineProperty(process, "platform", { value: platform }); };
afterEach(() => { Object.defineProperty(process, "platform", realPlatform); });
const failing = (code: string, syscall: string) => async (): Promise<void> => { throw Object.assign(new Error(code), { code, syscall }); };

describe("attemptRefusableChange", () => {
  it("returns null when the change succeeds", async () => {
    expect(await attemptRefusableChange(async () => {})).toBeNull();
  });

  it.each(["EPERM", "EBUSY", "EACCES"])("reports a Windows rename refused with %s", async (code) => {
    pin("win32");
    expect(await attemptRefusableChange(failing(code, "rename"))).toEqual({ code, syscall: "rename" });
  });

  it("rethrows the same refusal on POSIX, where a rename must succeed", async () => {
    pin("linux");
    await expect(attemptRefusableChange(failing("EPERM", "rename"))).rejects.toMatchObject({ code: "EPERM" });
  });

  it.each([["ENOENT", "rename"], ["EPERM", "unlink"]])("rethrows %s from %s even on Windows", async (code, syscall) => {
    pin("win32");
    await expect(attemptRefusableChange(failing(code, syscall))).rejects.toMatchObject({ code });
  });
});
