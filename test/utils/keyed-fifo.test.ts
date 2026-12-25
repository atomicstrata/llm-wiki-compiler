import { describe, expect, it, jest } from "bun:test";
import { acquireKeyedFifo } from "../../src/utils/keyed-fifo.js";

const timeoutError = (): Error => new Error("queue stalled");

describe("acquireKeyedFifo", () => {
  it("runs same-key entries in arrival order", async () => {
    const first = await acquireKeyedFifo("project", 100, timeoutError);
    const entered: number[] = [1];
    const second = acquireKeyedFifo("project", 100, timeoutError).then((release) => {
      entered.push(2);
      release();
    });
    const third = acquireKeyedFifo("project", 100, timeoutError).then((release) => {
      entered.push(3);
      release();
    });

    expect(entered).toEqual([1]);
    first();
    await Promise.all([second, third]);
    expect(entered).toEqual([1, 2, 3]);
  });

  it("does not serialize different keys", async () => {
    const first = await acquireKeyedFifo("a", 100, timeoutError);
    const second = await acquireKeyedFifo("b", 100, timeoutError);
    second();
    first();
  });

  it("rejects a waiter when the active entry makes no progress", async () => {
    const first = await acquireKeyedFifo("project", 100, timeoutError);
    try {
      await expect(acquireKeyedFifo("project", 20, timeoutError)).rejects.toThrow("queue stalled");
    } finally {
      first();
    }
  });

  it("resets the no-progress bound whenever an entry completes", async () => {
    jest.useFakeTimers();
    try {
      const first = await acquireKeyedFifo("project", 100, timeoutError);
      const second = acquireKeyedFifo("project", 50, timeoutError);
      const third = acquireKeyedFifo("project", 50, timeoutError).then((release) => { release(); return "ran"; }, (error: Error) => error.message);

      jest.advanceTimersByTime(35);
      first();
      const releaseSecond = await second;
      // 70 ms after it queued, "third" is past its own 50 ms bound but only 35 ms after the last progress.
      jest.advanceTimersByTime(35);
      releaseSecond();
      expect(await third).toBe("ran");
    } finally {
      jest.useRealTimers();
    }
  });
});
