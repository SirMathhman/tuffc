import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

const SOME = "struct Some<T> { field : T } ";
const NONE = "struct None<T> {} ";

test.each<[string, number]>([
  [`${SOME}let s = Some<I32> { field : 100 }; match (s) { case Some<I32> { field } => field; }`, 100],
  [`${NONE}let n = None<I32> {}; match (n) { case None<I32> {} => 0; }`, 0],
  [`${SOME}let s = Some<I32> { field : 5 }; if (s is Some<I32> { field }) { field } else 0I32`, 5],
  [`${NONE}let n = None<I32> {}; let t = if (n is None<I32> {}) { 1 } else 2; t`, 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  ["struct A { x : U8 } struct B { x : U8 } let a = A { x : 1U8 }; match (a) { case B { x } => 1U8; }", InterpretTuffReason.TypeMismatch, "names the struct \"B\""],
  [`${SOME}let s = Some<U8> { field : 1U8 }; match (s) { case Some<I32> { field } => 1; }`, InterpretTuffReason.TypeMismatch, "names the struct \"Some\""],
  [`${SOME}let s = Some<I32> { field : 1 }; match (s) { case Some<I32> { field } => 1; case Some<I32> { field } => 2; }`, InterpretTuffReason.MalformedExpression, "can never run"],
  [`${SOME}match (Some<I32> { field : 1 }) { case Foo<I32> {} => 0; case _ => 1; }`, InterpretTuffReason.MalformedExpression, "Foo"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});
