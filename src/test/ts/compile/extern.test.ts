import { expect, test } from "bun:test";
import { declined } from "./declines.ts";
import { interpretAndCompileTuff } from "../../../main/ts/interpret/interpret-tuff.ts";
import { guarded } from "../guards.ts";
import { outcomeOf } from "../outcome.ts";

const SOURCE = guarded("extern fn next() : I32; plusI32(next(), timesI32(next(), 10I32))");

test("a program that calls an extern fn is compiled", () => {
  expect(declined(SOURCE)).toBe(false);
});

test("a host function runs once for each call, although the program runs on both sides", () => {
  let calls = 0;
  const result = outcomeOf(interpretAndCompileTuff(SOURCE, {
    next: () => {
      calls += 1;
      return calls;
    },
  }));

  expect(result).toMatchObject({ ok: true, value: 21 });
  expect(calls).toBe(2);
});
