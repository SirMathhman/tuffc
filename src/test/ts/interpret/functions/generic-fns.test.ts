import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

test.each<[string, number]>([
  ["fn g<T : Int>(x : T) : T => x; fn h<T : Int>(x : T) : T => g<T>(x); h<U8>(1)", 1],
  ["fn first<T : Int>(&[T; 2].this) : T => [T; 2].this[0]; fn run<T : Int>(x : &[T; 2]) : T => first<T>(x); let a = [4, 5]; run<U8>(&a)", 4],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  ["fn g<L : Int>(x : [I32; L]) : I32 => x[0]; 1", InterpretTuffReason.MalformedExpression, "with the bound Int"],
  ["struct S<L> { a : [I32; L] } 1", InterpretTuffReason.MalformedExpression, "with no bound"],
  ["type A<L> = [I32; L]; 1", InterpretTuffReason.MalformedExpression, "with no bound"],
  ["fn g<L : USize>(x : L) : I32 => 1; 1", InterpretTuffReason.MalformedExpression, "where a type is required"],
  ["fn g<L : USize, M : USize>(x : [I32; L], y : [I32; M]) : [I32; L] => y; 1", InterpretTuffReason.TypeMismatch, "the length M"],
  ["fn g<L : USize>() : [I32; L] => [1, 2]; 1", InterpretTuffReason.TypeMismatch, "the length L"],
  ["fn g<T>(x : T, y : T) : T => x + y; 1", InterpretTuffReason.TypeMismatch, "T : Int"],
  ["fn g<L : USize>(x : [I32; L]) : I32 => 0I32; g<2>([1, 2, 3])", InterpretTuffReason.TypeMismatch, "3 elements"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause + result.error.fix).toContain(cause);
});
