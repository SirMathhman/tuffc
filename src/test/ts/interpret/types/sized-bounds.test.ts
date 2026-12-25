import { expect, test } from "bun:test";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { outcomeOf } from "../../outcome.ts";

// TYPE::MAX and TYPE::MIN stand for the largest and smallest value of a sized integer type, and have that type.
test.each<[string, number]>([
  ["I32::MAX", 2147483647],
  ["I32::MIN", -2147483648],
  ["U8::MAX", 255],
  ["I8::MIN", -128],
  ["let x = I8::MIN; x", -128],
  ["I32::MAX - I32::MAX", 0],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  ["I32::MIN - 1I32", InterpretTuffReason.Overflow],
  ["I32::MAX + 1I32", InterpretTuffReason.Overflow],
  ["let x : U8 = I32::MAX; 0", InterpretTuffReason.TypeMismatch],
  ["I32::FOO", InterpretTuffReason.MalformedExpression],
])("interpretTuff(%p) is a %p error", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason } });
});

// Reviewer-provided (architectural review of 6710b90): the cases the review asked to pin down.
test.each<[string, number]>([
  ["let x = U64::MAX; 0", 0],
  ["let v = I32::MAX; match (v) { case I32::MAX => 1; case _ => 0; }", 1],
  ["let v = I32::MIN; match (v) { case I32::MIN => 1; case _ => 0; }", 1],
])("interpretTuff(%p) returns %p (reviewer-provided)", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  ["0I32 - I32::MIN", InterpretTuffReason.Overflow],
  ["let x : U8 = U8::MAX + 1U8; x", InterpretTuffReason.Overflow],
  ["let I32 = 1; I32", InterpretTuffReason.MalformedExpression],
  ["namespace I32 { out let MAX = 1; } 0", InterpretTuffReason.MalformedExpression],
])("interpretTuff(%p) is a %p error (reviewer-provided)", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason } });
});
