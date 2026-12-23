/**
 * @file test/fixtures/settled-name.ts
 * @description How a promise settled, as one comparable string: `resolved`, or `<error name>:<errno code or message>`.
 * Tests of raw filesystem refusals compare this instead of unwrapping each rejection by hand.
 */

/** `resolved`, or the rejection's name and errno code (its message when it has no code). */
export const settledName = (work: Promise<unknown>): Promise<string> =>
  work.then(() => "resolved", (error: NodeJS.ErrnoException) => `${error.name}:${error.code ?? error.message}`);
