import { expect, test } from "bun:test";
import { compile } from "../../../main/ts/interpret/compile/compile.ts";
import { frontEnd } from "../../../main/ts/interpret/front-end.ts";
import { interpretAndCompileTuff } from "../../../main/ts/interpret/interpret-tuff.ts";

const SOURCE = "extern fn next() : I32; next() + next() * 10I32";

test("a program that calls an extern fn is compiled", () => {
  const tree = frontEnd(SOURCE, []);

  expect(tree.ok && compile(SOURCE, tree.value) !== undefined).toBe(true);
});

test("a host function runs once for each call, although the program runs on both sides", () => {
  let calls = 0;
  const result = interpretAndCompileTuff(SOURCE, {
    next: () => {
      calls += 1;
      return calls;
    },
  });

  expect(result).toMatchObject({ ok: true, value: 21 });
  expect(calls).toBe(2);
});
