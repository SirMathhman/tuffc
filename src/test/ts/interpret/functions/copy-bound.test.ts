import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

test.each<[string, number]>([
  ["fn copyOver<copy T>(param : T) : T => {\n  // A useless copy\n  let copy = param;\n  param\n}\n\ncopyOver(100)", 100],
  ["copy struct P { x : I32 } fn copyOver<copy T>(param : T) : T => { let copy = param; param } copyOver(P { x : 1 }).x", 1],
  ["// A comment that runs to the end of its line\n1", 1],
])("interpretTuff(%p) returns %p (copy bound)", (input, value) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: value });
});

test.each<[string, InterpretTuffReason, string]>([
  // Without the bound, reading param in a let moves it.
  ["fn copyOver<T>(param : T) : T => { let copy = param; param } copyOver(100)", InterpretTuffReason.UseAfterMove, "param"],
  // A struct that is not a copy struct is not a copy type.
  ["struct P { x : I32 } fn copyOver<copy T>(param : T) : T => param; copyOver(P { x : 1 }).x", InterpretTuffReason.TypeMismatch, "not a copy type"],
])("interpretTuff(%p) fails with %p (copy bound)", (input, reason, cause) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason, cause: expect.stringContaining(cause) } });
});
