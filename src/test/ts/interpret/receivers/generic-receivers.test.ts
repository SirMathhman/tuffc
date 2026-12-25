import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

const SUM_FN = "fn computeSum<T : Int, L : USize>(&[T; L].this) : T => { let mut sum = 0; for (element in [T; L].this) { sum += element; } sum }; ";

test.each<[string, number]>([
  [`${SUM_FN}let array = [1, 2, 3]; array.computeSum<I32, 3>()`, 6],
  [`${SUM_FN}let array = [1, 2, 3]; array.computeSum<U8, 3>()`, 6],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  [`${SUM_FN}let array = [1, 2, 3]; array.computeSum<Bool, 3>()`, InterpretTuffReason.TypeMismatch, "not a sized integer type"],
  [`${SUM_FN}let array = [1, 2, 3]; array.computeSum<I32, I32>()`, InterpretTuffReason.TypeMismatch, "not a length within USize"],
  [`${SUM_FN}let other = [1, 2]; other.computeSum<I32, 3>()`, InterpretTuffReason.TypeMismatch, "computeSum"],
  ["fn f<T : Foo>(a : T) => 1; f<I32>(1I32)", InterpretTuffReason.MalformedExpression, "a bound is required after"],
  ["struct S<T : Int> { x : T } 1", InterpretTuffReason.MalformedExpression, "has a bound, where a struct or alias has none"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});
