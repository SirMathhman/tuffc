import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

test.each<[string, number]>([
  ["fn get() => ({\n  if (true) return 100;\n  0\n} + 50);\n\nget()", 100],
  ["fn get() => {\n  if (true) return 100;\n  0\n} + 50;\n\nget()", 100],
  ["fn get() => ({\n  if (false) return 100;\n  0\n} + 50);\n\nget()", 50],
  ["fn f() => { let mut i = 0; while (true) { i = i + 1; if (i == 3) return i; } 0 }; f()", 3],
  ["fn f() : I32 => { return 7; 0 }; f() + 1", 8],
  ["fn f() => { if (true) { if (true) return 5; } 0 }; f()", 5],
  ["fn f(x: I32) => x + 1; f(1)", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason]>([
  ["return 1; 2", InterpretTuffReason.MalformedExpression],
  ["fn f() : Bool => { return 7; true }; f()", InterpretTuffReason.TypeMismatch],
  ["fn f(b: Bool) => { if (b) return 1; true }; f(true)", InterpretTuffReason.TypeMismatch],
  ["fn W() => { out let x = 1; return 2; this } W()", InterpretTuffReason.MalformedExpression],
  ["let f = (x : I32) => { return x; }; f(1)", InterpretTuffReason.MalformedExpression],
])("interpretTuff(%p) is an error with reason %p", (input, reason) => {
  const result = interpretTuff(input);
  expect(result).toMatchObject({ ok: false, error: { reason } });
});
