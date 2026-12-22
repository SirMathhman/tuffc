import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

test.each<[string, number]>([
  ["let mut a = 1I32; fn set() : Void => { a = 5I32; }; set(); a", 5],
  ["fn g() : Void => { let x = 1I32; }; g(); 7I32", 7],
  ["fn g() : Void => { let x = 1I32; }; fn h() : Void => { g(); }; h(); 9I32", 9],
  ["fn g() : Void => { let x = 1I32; }; fn k(x : I32) : I32 => { let y = { 1I32 }; y }; g(); k(2I32)", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason, string]>([
  ["fn g() : Void => { let x = 1I32; }; let v = g(); 7I32", InterpretTuffReason.TypeMismatch, "gives Void, where a value is required"],
  ["fn g() : Void => { let x = 1I32; }; g()", InterpretTuffReason.TypeMismatch, "gives Void, where a value is required"],
  ["fn g() : Void => { let x = 1I32; }; g() + 1I32", InterpretTuffReason.TypeMismatch, "gives Void, where a value is required"],
  ["fn g() : Void => { let x = 1I32; }; fn h(x : I32) : I32 => x; h(g())", InterpretTuffReason.TypeMismatch, "gives Void, where a value is required"],
  ["fn g() : Void => { let x = 1I32; }; fn h() : Void => g(); h(); 9I32", InterpretTuffReason.TypeMismatch, "gives Void, where a value is required"],
  ["fn g() : Void => { 5I32 }; 1I32", InterpretTuffReason.TypeMismatch, "but the return type is a void"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = interpretTuff(input);
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});
