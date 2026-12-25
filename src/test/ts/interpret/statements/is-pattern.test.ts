import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../guards.ts";
import { outcomeOf } from "../../outcome.ts";

const POINT = "struct P { x : U8, y : U8 } let p = P { x : 1U8, y : 2U8 }; ";

test.each<[string, number]>([
  ["let v = [1U8, 2U8]; let r = if (v is [a, b]) a else 0U8; r", 1],
  ["let v = [1U8, 2U8]; let r = if (v is [a, b]) b else 0U8; r", 2],
  ["let v = [1U8, 2U8]; let r = v is [a, b]; r", 1],
  ["let v = [1U8, 2U8, 3U8]; let r = v is [a, b]; r", 0],
  [`${POINT}let r = if (p is { x, y: z }) z else 0U8; r`, 2],
  [`${POINT}let r = if (p is { w }) 1U8 else 0U8; r`, 0],
  ["let v = [1U8, 2U8]; let r = v is [a, b]; v[0]", 1],
  ["let v = [1U8, 2U8]; let w: [U8; 2] = v; w[0]", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  ["let v = [1U8, 2U8]; let r = if (v is [a, b]) a else 0U8; a", InterpretTuffReason.UnknownIdentifier, "no binding named \"a\""],
  ["let v = [1U8, 2U8]; if (v is [a, b]) { a = 5U8; } 1", InterpretTuffReason.ImmutableAssignment, "was declared without mut"],
  ["let v = [1U8, 2U8]; if ([1U8, 2U8][0] is [a, b]) 1U8 else 0U8", InterpretTuffReason.MalformedExpression, "is not a name"],
  ["let v = 1U8; let r = v is [a]; r", InterpretTuffReason.TypeMismatch, "takes the parts of an array"],
  ["let v = 1U8; v is [a, b]", InterpretTuffReason.TypeMismatch, "takes the parts of an array"],
  [`${POINT}p is [a, b]`, InterpretTuffReason.TypeMismatch, "takes the parts of an array"],
])("interpretTuff(%p) fails with %p whose cause mentions %p", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));

  expect(result).toMatchObject({ ok: false, error: { reason } });
  expect(result.ok ? "" : result.error.cause).toContain(cause);
});

test.each<[string, number]>([
  ["let v = [1U8, 2U8]; let t = if (v is [a, b]) { a } else 0U8; v[0]", 1],
  ["let v = [[1U8], [2U8]]; let t = if (v is [p, q]) { p[0] } else 0U8; v[1][0]", 2],
  ["let mut v = [1U8, 2U8]; let t = if (v is [mut a, b]) { a = 9U8; a } else 0U8; plusU8(v[0], t)", 10],
  ["let mut v = [1U8, 2U8]; let t = if (v is [mut a, b]) { a = 9U8; a } else 0U8; v[0]", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});
