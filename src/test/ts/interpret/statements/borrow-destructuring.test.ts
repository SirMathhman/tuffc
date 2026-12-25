import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../guards.ts";
import { outcomeOf } from "../../outcome.ts";

const POINT = "struct P { x : U8, y : U8 } let p = P { x : 1U8, y : 2U8 }; ";

test.each<[string, number]>([
  ["let arr = [1U8, 2U8]; let &[a, b] = arr; plusU8(*a, *b)", 3],
  ["let arr = [1U8, 2U8]; let &[a, b] = arr; plusU8(arr[0], *b)", 3],
  ["let arr = [1U8, 2U8]; let &[_, b] = arr; *b", 2],
  [`${POINT}let &{ x, y } = p; plusU8(*x, *y)`, 3],
  [`${POINT}let &{ x: a } = p; *a`, 1],
  ["let arr = [1U8, 2U8]; let r = if (arr is &[a, b]) { plusU8(*a, *b) } else 0U8; plusU8(arr[1], r)", 5],
  ["let arr = [1U8, 2U8, 3U8]; if (arr is &[a, b]) { *a } else 9U8", 9],
  ["let arr = [1U8, 2U8]; let t = match (arr) { case &[a, b] => plusU8(*a, *b); }; plusU8(arr[0], t)", 4],
  ["let mut arr = [1U8, 2U8]; let &[a, b] = arr; let t = plusU8(*a, *b); arr[0] = 9U8; t", 3],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  ["let arr = [1U8, 2U8]; let &[mut a, b] = arr; *b", InterpretTuffReason.MalformedExpression, "mut"],
  ["let &[a, b] = [1U8, 2U8]; *a", InterpretTuffReason.MalformedExpression, "not a name"],
  ["let arr = [1U8, 2U8]; let &[a, b, c] = arr; *a", InterpretTuffReason.TypeMismatch, "3 parts"],
  ["match ([1U8, 2U8]) { case &[a, b] => *a; }", InterpretTuffReason.MalformedExpression, "not a name"],
  ["let mut arr = [1U8, 2U8]; let &[a, b] = arr; arr[0] = 9U8; *a", InterpretTuffReason.ReferenceMisuse, "is written while"],
  ["let arr = [1U8, 2U8]; let t = match (arr) { case [c, d] => c; case &[a, b] => *a; }; t", InterpretTuffReason.MalformedExpression, "can never run"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});
