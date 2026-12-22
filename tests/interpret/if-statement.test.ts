import { expect, test } from "bun:test";
import { interpretTuff } from "../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../src/diagnostics/diagnostic.ts";
import { ok } from "../../src/diagnostics/result.ts";

test("let mut x = 0; if (true) { x = 2; } else { x = 3; } x => 2", () => {
  expect(interpretTuff("let mut x = 0; if (true) { x = 2; } else { x = 3; } x")).toEqual(ok(2));
});

test.each<[string, number]>([
  ["let mut x = 0; if (false) { x = 2; } else { x = 3; } x", 3],
  ["let mut x = 0; if (false) { x = 2; } x", 0],
  ["let mut x = 0; if (true) x = 2; else x = 3; x", 2],
  ["let mut x = 0; if (false) x = 2; else x = 3; x", 3],
  ["let mut x = 0; if (1 < 2) { x = 5; } x", 5],
  ["if (true) 2 else 3", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test("a non-boolean condition in the statement form is a type mismatch", () => {
  expect(interpretTuff("let mut x = 0; if (1) { x = 2; } x")).toMatchObject({
    ok: false,
    error: {
      reason: InterpretTuffReason.TypeMismatch,
      cause: expect.stringContaining("boolean is required"),
    },
  });
});

test("a let inside a bare branch is malformed", () => {
  expect(interpretTuff("if (true) let y = 1; 2")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});
