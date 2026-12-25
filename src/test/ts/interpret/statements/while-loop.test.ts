import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

test("let mut x = 0; while (x < 4) { x += 1; } x => 4", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 0; while (x < 4) { x += 1; } x"))).toEqual({ ok: true, value: 4 });
});

test.each<[string, number]>([
  ["let mut x = 5; while (x < 4) { x += 1; } x", 5],
  ["let mut x = 0; let mut y = 0; while (y < 2) { y += 1; while (x < 3) { x += 1; } } x", 3],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test("a non-boolean while condition is a type mismatch", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 0; while (1) { x += 1; } x"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TypeMismatch },
  });
});

test("a while body with a final value is malformed", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 0; while (x < 4) { x += 1; x } x"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});

test("while is reserved and cannot be used as a value", () => {
  expect(outcomeOf(interpretAndCompileTuff("1 + while"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});

test("a single loop of 9999 iterations is still accepted", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 0; while (x < 9999) { x += 1; } x"))).toEqual({ ok: true, value: 9999 });
});

test("an empty while body is a valid statement", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 0; while (false) { } x"))).toEqual({ ok: true, value: 0 });
});
