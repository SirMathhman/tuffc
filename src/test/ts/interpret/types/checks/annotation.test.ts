import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

test.each<[string, number]>([
  ["let x : U8 = 100U8; x is U8", 1],
  ["let x: U8 = 1; x is U8", 1],
  ["let x: U8 = 255; x", 255],
  ["let x: U8 = 1U8; x + 1U8", 2],
  ["let x: [I32; 2] = [1, 2]; x[1]", 2],
  ["let x: [I32; 2] = [1, 2]; x is [I32; 2]", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  ["let x: U8 = 300; x", InterpretTuffReason.Overflow],
  ["let x: U8 = 100U16; x", InterpretTuffReason.TypeMismatch],
  ["let x: [I32; 2] = [1, 2, 3]; x[0]", InterpretTuffReason.TypeMismatch],
  ["let x: U7 = 1; x", InterpretTuffReason.MalformedExpression],
  ["let x: U8 1; x", InterpretTuffReason.MalformedExpression],
])("interpretTuff(%p) is a %p error", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason } });
});

test("a plain literal in a branch that does not run is range-checked (reviewer-provided)", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x: U8 = if (true) 1 else 300; x"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.Overflow },
  });
});

test("a plain literal in the else branch is range-checked too (reviewer-provided)", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x: U8 = if (false) 300 else 1; x"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.Overflow },
  });
});

test("an if whose branches both fit is accepted (reviewer-provided)", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x: U8 = if (true) 1 else 2; x"))).toEqual({ ok: true, value: 1 });
});

test("an out-of-range element in an array literal is an overflow naming the element (reviewer-provided)", () => {
  const result = outcomeOf(interpretAndCompileTuff("let x: [U8; 2] = [300, 2]; x[1]"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.Overflow } });
  expect(result.ok ? "" : result.error.cause).toContain("300");
});

test("an array of the wrong length says how many elements it has (reviewer-provided)", () => {
  const result = outcomeOf(interpretAndCompileTuff("let x: [U8; 2] = [1U8, 2U8]; let y: [U8; 3] = x; y[0]"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch } });
  expect(result.ok ? "" : result.error.cause).toContain("2 elements");
});

test("an array literal of the wrong length says how many elements it has (reviewer-provided)", () => {
  const result = outcomeOf(interpretAndCompileTuff("let x: [I32; 2] = [1, 2, 3]; x[1]"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch } });
  expect(result.ok ? "" : result.error.cause).toContain("3 elements");
});
