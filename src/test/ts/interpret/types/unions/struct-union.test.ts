import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

const OPTION = "struct Some<T> { field : T } struct None<T> {} type Option<T> = Some<T> | None<T>; ";
const SOME_100 = `${OPTION}let option : Option<I32> = Some<I32> { field : 100 }; `;
const NONE = `${OPTION}let option : Option<I32> = None<I32> {}; `;

test.each<[string, number]>([
  [`${SOME_100}match (option) { case Some<I32> { field } => field; case None<I32> {} => 0; }`, 100],
  [`${NONE}match (option) { case Some<I32> { field } => field; case None<I32> {} => 0; }`, 0],
  [`${SOME_100}if (option is Some<I32> { field }) { field } else 0`, 100],
  [`${NONE}if (option is Some<I32> { field }) { field } else 0`, 0],
  ["let r = if (true) 0 else 5I32; r", 0],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  [`${SOME_100}match (option) { case Some<I32> { field } => field; }`, InterpretTuffReason.MalformedExpression, "do not cover every value"],
  [`${SOME_100}match (option) { case Other<I32> { field } => field; case _ => 0; }`, InterpretTuffReason.MalformedExpression, "Other is not a struct"],
  [`${SOME_100}match (option) { case Some<U8> { field } => 1; case None<I32> {} => 0; }`, InterpretTuffReason.TypeMismatch, "is not a member of"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});
