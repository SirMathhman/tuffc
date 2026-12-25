import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../guards.ts";
import { outcomeOf } from "../../outcome.ts";

const POINT = "struct P { x : U8, y : U8 } let p = P { x : 1U8, y : 2U8 }; ";

test.each<[string, number]>([
  ["let [a, b] = [1U8, 2U8]; b", 2],
  ["let [a, _, c] = [1U8, 2U8, 3U8]; c", 3],
  ["let mut [a, b] = [1U8, 2U8]; a = 5U8; a", 5],
  ["let [mut a, b] = [1U8, 2U8]; a = 7U8; a", 7],
  [`${POINT}let { x, y } = p; plusU8(x, y)`, 3],
  [`${POINT}let { y: b } = p; b`, 2],
  [`${POINT}let { x } = p; x`, 1],
  [`${POINT}let { mut x, y: mut z } = p; x = 9U8; plusU8(x, z)`, 11],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  ["let [a, b] = [1U8]; a", InterpretTuffReason.TypeMismatch, "the pattern has 2 parts, but the array has 1 element"],
  [`${POINT}let { z } = p; 1`, InterpretTuffReason.TypeMismatch, "the struct \"P\" has no field \"z\""],
  ["let [a, a] = [1U8, 2U8]; a", InterpretTuffReason.MalformedExpression, "is bound by two parts of one pattern"],
  [`${POINT}let { x, x: y } = p; 1`, InterpretTuffReason.MalformedExpression, "is taken twice in one pattern"],
  ["let [] = [1U8]; 1", InterpretTuffReason.MalformedExpression, "the pattern has no parts"],
  ["let [[a]] = [1U8]; 1", InterpretTuffReason.MalformedExpression, "where a name is required in a pattern"],
  ["let [a]: [U8; 1] = [1U8]; a", InterpretTuffReason.MalformedExpression, "where \"=\" is required after a pattern"],
  ["let [a] = 1U8; a", InterpretTuffReason.TypeMismatch, "takes the parts of an array, but the value is a u8"],
  [`${POINT}let { x } = [1U8]; 1`, InterpretTuffReason.TypeMismatch, "takes the fields of a struct, but the value is an array of u8"],
])("interpretTuff(%p) fails with %p whose cause mentions %p", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));

  expect(result).toMatchObject({ ok: false, error: { reason } });
  expect(result.ok ? "" : result.error.cause).toContain(cause);
});

test.each<[string, InterpretTuffReason, string]>([
  ["let arr = [1U8, 2U8]; let [a, 3] = arr; a", InterpretTuffReason.MalformedExpression, `found "3" at line 1, column 31`],
  ["let arr = [1U8, 2U8]; let [a, ] = arr; a", InterpretTuffReason.MalformedExpression, `found "]"`],
  ["let arr = [1U8, 2U8]; let [a, if] = arr; a", InterpretTuffReason.MalformedExpression, "found \"if\" at line 1, column 31"],
])("interpretTuff(%p) fails with %p whose cause mentions %p", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));

  expect(result).toMatchObject({ ok: false, error: { reason } });
  expect(result.ok ? "" : result.error.cause).toContain(cause);
});

test("destructuring a reference gives a fix that names the indexed form", () => {
  const result = outcomeOf(interpretAndCompileTuff("let arr = [1U8, 2U8]; let r = &arr; let [a, b] = r; a"));

  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch } });
  expect(result.ok ? "" : result.error.fix).toContain("r[0]");
});

test("the indexed form through a reference is accepted", () => {
  expect(outcomeOf(interpretAndCompileTuff("let arr = [1U8, 2U8]; let r = &arr; r[0]"))).toEqual({ ok: true, value: 1 });
});

test("a destructuring of copy elements leaves the array usable", () => {
  expect(outcomeOf(interpretAndCompileTuff("let arr = [1U8, 2U8]; let [a, b] = arr; arr[0]"))).toMatchObject({ ok: true, value: 1 });
});
