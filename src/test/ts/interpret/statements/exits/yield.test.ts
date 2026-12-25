import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../../guards.ts";
import { outcomeOf } from "../../../outcome.ts";

test.each<[string, number]>([
  ["let x = {\n  if (true) yield 100;\n  0\n};\nx", 100],
  ["let x = { yield 1; 2 }; x", 1],
  ["fn f(b : Bool) : I32 => { if (b) yield 5; 6 }; plusI32(f(true), f(false))", 11],
  ["let mut n = 0; let x = { while (true) { n = n + 1; if (n == 3) yield n; } 0 }; x", 3],
  ["let x = { if (false) yield 1U8; 2 }; x", 2],
  // A move on a path that yields does not reach the statements after it.
  ["struct P { x : I32 } let p = P { x : 1 }; let v = { if (false) yield p; p }; v.x", 1],
  // A yield drops the values its block owns, even when the yielded value only reads one of them.
  ["let mut c = 0; struct W { f : I32 } fn drop(W.this) => { c = c + 1; } let v = { let w = W { f : 7 }; if (true) yield w.f; 0 }; c", 1],
  ["let mut c = 0; struct W { f : I32 } fn drop(W.this) => { c = c + 1; } let n = { { let w = W { f : 1 }; yield w.f; } 0 }; c", 1],
  ["let mut c = 0; struct W { f : I32 } fn drop(W.this) => { c = c + 1; } let v = { for (e in [1, 2]) { let w = W { f : e }; if (e == 1) yield w.f; } 0 }; c", 1],
  // A yield inside a fn body leaves the fn's body with its value.
  ["fn g() : I32 => { yield 7; 1 } g()", 7],
  ["fn g(a : &I32) : &I32 => { if (true) yield a; a } let z = 1I32; *g(&z)", 1],
])("interpretTuff(%p) returns %p (yield)", (input, value) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: value });
});

test.each<[string, InterpretTuffReason, string]>([
  // A move or a store on a path that yields reaches the end of the block, as it would on any other path.
  ["let a = 1I32; let mut r = &a; let v = { let b = 2I32; if (true) { r = &b; yield 1; } 0 }; *r", InterpretTuffReason.ReferenceMisuse, "b"],
  ["let a = 1I32; let mut x = 2I32; let mut r = &a; let v = { if (true) { r = &x; yield 1; } 0 }; x = 5; *r", InterpretTuffReason.ReferenceMisuse, "x"],
  // The yield and the final value must have one type.
  ["let x = { yield true; 0 }; x", InterpretTuffReason.TypeMismatch, "the same type"],
  // The final value is a plain number that does not fit the sized type of the yield.
  ["let x = { if (false) yield 1U8; 300 }; x", InterpretTuffReason.Overflow, "outside the range"],
  // A yield leaves a braced block, and the program itself is not one.
  ["yield 1; 2", InterpretTuffReason.MalformedExpression, "not inside a braced block"],
  ["let mut n = 0; yield n; n = 1; n", InterpretTuffReason.MalformedExpression, "not inside a braced block"],
  // A reference to a name of a block may not be the block's value, once a yield leaves the block with it.
  ["let z = 1I32; let r = { let y = 2I32; yield &y; &z }; *r", InterpretTuffReason.ReferenceMisuse, "y"],
  ["let a = 1I32; let b = 1I32; let mut c = a; let r = { if (true) yield &c; &b }; c = 5; *r", InterpretTuffReason.ReferenceMisuse, "c"],
  ["let f = { let mut n = 1; yield () => n; () => 2 }; f()", InterpretTuffReason.ReferenceMisuse, "n"],
  ["fn g(a : &I32) : &I32 => { let y = 7I32; yield &y; a } let z = 1I32; *g(&z)", InterpretTuffReason.ReferenceMisuse, "y"],
])("interpretTuff(%p) fails with %p (yield)", (input, reason, cause) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason, cause: expect.stringContaining(cause) } });
});

test("a yield of an array copy leaves the array usable after a branch", () => {
  expect(outcomeOf(interpretAndCompileTuff("let p = [1]; let v = { if (true) { let m = p; yield 1; } 0 }; p[0]"))).toMatchObject({ ok: true, value: 1 });
});

test("a yield of an array copy leaves the array usable after a loop", () => {
  expect(outcomeOf(interpretAndCompileTuff("let p = [1]; let v = { while (true) { let m = p; yield 1; } 0 }; p[0]"))).toMatchObject({ ok: true, value: 1 });
});
