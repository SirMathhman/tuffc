import { expect, test } from "bun:test";
import { interpretTuff } from "../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../src/diagnostics/diagnostic.ts";
import { ok } from "../../src/diagnostics/result.ts";

test("let mut x = 0; while (x < 4) { x += 1; } x => 4", () => {
  expect(interpretTuff("let mut x = 0; while (x < 4) { x += 1; } x")).toEqual(ok(4));
});

test.each<[string, number]>([
  ["let mut x = 5; while (x < 4) { x += 1; } x", 5],
  ["let mut x = 0; let mut y = 0; while (y < 2) { y += 1; while (x < 3) { x += 1; } } x", 3],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test("a non-boolean while condition is a type mismatch", () => {
  expect(interpretTuff("let mut x = 0; while (1) { x += 1; } x")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TypeMismatch },
  });
});

test("a loop that never ends stops with a loop-limit diagnostic", () => {
  expect(interpretTuff("let mut x = 0; while (true) { x += 1; } x")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.LoopLimit },
  });
});

test("a while body with a final value is malformed", () => {
  expect(interpretTuff("let mut x = 0; while (x < 4) { x += 1; x } x")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});

test("while is reserved and cannot be used as a value", () => {
  expect(interpretTuff("1 + while")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});
