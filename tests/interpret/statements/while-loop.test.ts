import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

test("let mut x = 0; while (x < 4) { x += 1; } x => 4", () => {
  expect(interpretAndCompileTuff("let mut x = 0; while (x < 4) { x += 1; } x")).toEqual(ok(4));
});

test.each<[string, number]>([
  ["let mut x = 5; while (x < 4) { x += 1; } x", 5],
  ["let mut x = 0; let mut y = 0; while (y < 2) { y += 1; while (x < 3) { x += 1; } } x", 3],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretAndCompileTuff(input)).toEqual(ok(expected));
});

test("a non-boolean while condition is a type mismatch", () => {
  expect(interpretAndCompileTuff("let mut x = 0; while (1) { x += 1; } x")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TypeMismatch },
  });
});

test("a loop that never ends stops with a loop-limit diagnostic", () => {
  expect(interpretAndCompileTuff("let mut x = 0; while (true) { x += 1; } x")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.LoopLimit },
  });
});

test("a while body with a final value is malformed", () => {
  expect(interpretAndCompileTuff("let mut x = 0; while (x < 4) { x += 1; x } x")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});

test("while is reserved and cannot be used as a value", () => {
  expect(interpretAndCompileTuff("1 + while")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});

test("a program that runs too many statements in total stops with a loop-limit diagnostic", () => {
  const started = performance.now();
  expect(
    interpretAndCompileTuff(
      "let mut i = 0; while (i < 10000) { let mut j = 0; while (j < 10000) { j += 1; } i += 1; } i",
    ),
  ).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.LoopLimit } });
  expect(performance.now() - started).toBeLessThan(2000);
});

test("nested loops that exceed the program budget stop with a loop-limit diagnostic", () => {
  expect(
    interpretAndCompileTuff("let mut i = 0; while (i < 3000) { let mut j = 0; while (j < 3000) { j += 1; } i += 1; } i"),
  ).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.LoopLimit } });
});

test("a single loop of 9999 iterations is still accepted", () => {
  expect(interpretAndCompileTuff("let mut x = 0; while (x < 9999) { x += 1; } x")).toEqual(ok(9999));
});

test("an empty while body is a valid statement", () => {
  expect(interpretAndCompileTuff("let mut x = 0; while (false) { } x")).toEqual(ok(0));
});
