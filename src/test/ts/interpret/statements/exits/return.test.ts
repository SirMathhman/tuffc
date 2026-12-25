import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../../guards.ts";
import { outcomeOf } from "../../../outcome.ts";

test.each<[string, number]>([
  ["fn get() => ({\n  if (true) return 100;\n  0\n} + 50);\n\nget()", 100],
  ["fn get() => {\n  if (true) return 100;\n  0\n} + 50;\n\nget()", 100],
  ["fn get() => ({\n  if (false) return 100;\n  0\n} + 50);\n\nget()", 50],
  ["fn f() => { let mut i = 0; while (true) { i = i + 1; if (i == 3) return i; } 0 }; f()", 3],
  ["fn f() : I32 => { return 7; 0 }; plusI32(f(), 1)", 8],
  ["fn f() => { if (true) { if (true) return 5; } 0 }; f()", 5],
  ["fn f(x: I32) => plusI32(x, 1); f(1)", 2],
  ["fn f() : [I32; 2] => { return [1, 2]; [3, 4] }; f()[0]", 1],
  ["let x : [I32; 1] = { yield [5]; [0] }; x[0]", 5],
  ["fn P() => { out fn g() => { if (true) return 5; 0 }; this } P().g()", 5],
  ["fn f(p : [I32; 1]) : [I32; 1] => { let v = { if (false) return p; 0 }; p } f([5])[0]", 5],
  // Each path before a return shares its exit, which is kept once, so this is checked in linear time.
  [`fn f() => { if (false) return 1; ${"if (false) {} ".repeat(30)}0 }; f()`, 0],
  [`let x = { ${"while (false) { if (false) yield 1; ".repeat(14)}${"} ".repeat(14)}0 }; x`, 0],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  ["return 1; 2", InterpretTuffReason.MalformedExpression],
  ["fn f() : Bool => { return 7; true }; f()", InterpretTuffReason.TypeMismatch],
  ["fn f(b: Bool) => { if (b) return 1; true }; f(true)", InterpretTuffReason.TypeMismatch],
  ["fn W() => { out let x = 1; return 2; this } W()", InterpretTuffReason.MalformedExpression],
  ["let f = (x : I32) => { return x; }; f(1)", InterpretTuffReason.MalformedExpression],
  // The returned value and the accesses on the way out are checked at the end of the fn, from any depth of blocks.
  ["fn f(a : &I32) : &I32 => { let y = 7I32; let q = { return &y; 0 }; a } let z = 1I32; *f(&z)", InterpretTuffReason.ReferenceMisuse],
  ["fn f(a : &I32) : &I32 => { let y = 7I32; let q = { if (true) return &y; 0 }; a } let z = 1I32; *f(&z)", InterpretTuffReason.ReferenceMisuse],
  // The values a block owns are dropped on the way out, so what a drop writes is checked there too.
  ["let mut c = 0; struct W { f : I32 } fn drop(W.this) => { c = c + 1; }; let r = &c; let v = { let w = W { f : 1 }; yield 1; w.f }; *r", InterpretTuffReason.ReferenceMisuse],
  ["fn id<T>(a : T) => a; id(1)", InterpretTuffReason.MalformedExpression],
])("interpretTuff(%p) is an error with reason %p", (input, reason) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason } });
});
