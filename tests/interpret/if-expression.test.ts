import { expect, test } from "bun:test";
import { interpretTuff } from "../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../src/diagnostics/diagnostic.ts";
import { ok } from "../../src/diagnostics/result.ts";

test("let x = if (true) 2 else 3; x => 2", () => {
  expect(interpretTuff("let x = if (true) 2 else 3; x")).toEqual(ok(2));
});

test.each<[string, number]>([
  ["if (false) 2 else 3", 3],
  ["if (1 < 2) true else false", 1],
  ["1 + if (false) 2 else 3", 4],
  ["if (true) 2 else 3 + 1", 3],
  ["if (false) 2 else { 4 } * 2", 8],
  ["if (true) { let y = 5; y } else 0", 5],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test("only the selected branch runs", () => {
  expect(interpretTuff("let mut n = 0; if (true) 1 else { n = 9; 2 }")).toEqual(ok(1));
});

test("a non-boolean condition is a type mismatch", () => {
  expect(interpretTuff("if (1) 2 else 3")).toMatchObject({
    ok: false,
    error: {
      reason: InterpretTuffReason.TypeMismatch,
      cause: expect.stringContaining("boolean is required"),
    },
  });
});

test("if without else is malformed", () => {
  expect(interpretTuff("if (true) 2")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});

test("if is reserved and cannot be a name", () => {
  expect(interpretTuff("let if = 1; if")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});
