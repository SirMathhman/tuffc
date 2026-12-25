import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

test.each<[string, number]>([
  ["let mut a = 1I32; fn set() : Void => { a = 5I32; }; set(); a", 5],
  ["fn g() : Void => { let x = 1I32; }; g(); 7I32", 7],
  ["fn g() : Void => { let x = 1I32; }; fn h() : Void => { g(); }; h(); 9I32", 9],
  ["fn g() : Void => { let x = 1I32; }; fn k(x : I32) : I32 => { let y = { 1I32 }; y }; g(); k(2I32)", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  ["fn g() : Void => { let x = 1I32; }; let v = g(); 7I32", InterpretTuffReason.TypeMismatch, "gives Void, where a value is required"],
  ["fn g() : Void => { let x = 1I32; }; g()", InterpretTuffReason.TypeMismatch, "gives Void, where a value is required"],
  ["fn g() : Void => { let x = 1I32; }; g() + 1I32", InterpretTuffReason.TypeMismatch, "gives Void, where a value is required"],
  ["fn g() : Void => { let x = 1I32; }; fn h(x : I32) : I32 => x; h(g())", InterpretTuffReason.TypeMismatch, "gives Void, where a value is required"],
  ["fn g() : Void => { let x = 1I32; }; fn h() : Void => g(); h(); 9I32", InterpretTuffReason.TypeMismatch, "gives Void, where a value is required"],
  ["fn g() : Void => { 5I32 }; 1I32", InterpretTuffReason.TypeMismatch, "but the return type is Void"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test.each<[string, number]>([
  ["fn g() : Void => { }; g(); 7I32", 7],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test("a Void type argument is refused by the parser", () => {
  const result = outcomeOf(interpretAndCompileTuff("fn g() : Void => { let a = 1I32; a; }; fn id<T>(v : T) : T => v; id<Void>(g()); 2I32"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
});

test("a Void body with a value names Void in its message", () => {
  const result = outcomeOf(interpretAndCompileTuff("fn g() : Void => { 5I32 }; g(); 1I32"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch } });
  if (!result.ok) expect(result.error.cause).toContain("Void");
});
