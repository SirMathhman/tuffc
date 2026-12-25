import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

test.each<[string, number]>([
  ["let x = 100U8; x", 100],
  ["200U8 + 55U8", 255],
  ["1U8 + 1", 2],
  ["10U8 / 3U8", 3],
  ["3I8 - 5I8", -2],
  ["65535U16 - 65534U16", 1],
  ["let mut x = 0U32; x = 4294967295U32; x", 4294967295],
  ["let mut x = 0U8; x = 1; x", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  ["256U8", InterpretTuffReason.Overflow],
  ["200U8 + 100U8", InterpretTuffReason.Overflow],
  ["200U8 + 100", InterpretTuffReason.Overflow],
  ["1U8 - 2U8", InterpretTuffReason.Overflow],
  ["1U8 + 1U16", InterpretTuffReason.TypeMismatch],
  ["1U8 < 2", InterpretTuffReason.TypeMismatch],
  ["100U8x", InterpretTuffReason.MalformedExpression],
])("interpretTuff(%p) is a %p error", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason } });
});

test("a plain number next to a sized integer gets the suffix in its fix (reviewer-provided)", () => {
  const result = outcomeOf(interpretAndCompileTuff("let x = 1U8; x == 1"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch } });
  expect(result.ok ? "" : result.error.fix).toContain("1U8");
});

test("the same sized type on both sides is allowed (reviewer-provided)", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x = 1U8; x + 1U8"))).toEqual({ ok: true, value: 2 });
});

test("two different sized types do not suggest removing a suffix (reviewer-provided)", () => {
  const result = outcomeOf(interpretAndCompileTuff("1U8 + 1U16"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch } });
  expect(result.ok ? "" : result.error.fix).not.toContain("without a suffix");
});

test("comparing a sized integer with a boolean names the sized type (reviewer-provided)", () => {
  const result = outcomeOf(interpretAndCompileTuff("1U8 == true"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch } });
  expect(result.ok ? "" : result.error.fix).toMatch(/U8/);
});

test("assigning a plain number to a sized name names the suffix (reviewer-provided)", () => {
  const result = outcomeOf(interpretAndCompileTuff("let mut x = 1U8; x = 2U16; x"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch } });
  expect(result.ok ? "" : result.error.fix).toContain("u8");
});
