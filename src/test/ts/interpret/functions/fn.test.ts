import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../guards.ts";
import { outcomeOf } from "../../outcome.ts";

test.each<[string, number]>([
  ["fn f(x: I32) => x; 1", 1],
  ["fn add(first : I32, second : I32) : I32 => plusI32(first, second); add(3, 4)", 7],
  ["fn one() : I32 => 1; one()", 1],
  ["let base = 10I32; fn plus(x: I32) : I32 => plusI32(x, base); plus(1)", 11],
  ["let mut n = 1I32; fn read() : I32 => n; n = 5I32; read()", 5],
  ["fn not(x: Bool) : Bool => !x; not(false)", 1],
  ["fn first(xs: [I32; 2]) : I32 => xs[0]; first([7, 8])", 7],
  ["fn pair(x: I32) : [I32; 2] => [x, x]; pair(3)[1]", 3],
  ["fn double(x: I32) : I32 => plusI32(x, x); fn quad(x: I32) : I32 => double(double(x)); quad(2)", 8],
  ["let x = { fn f(a: U8) : U8 => plusU8(a, 1U8); f(1) }; x", 2],
  ["fn f(x: I32) : I32 => x; fn f(x: I32) : I32 => plusI32(x, 1I32); f(1)", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  ["add(1)", InterpretTuffReason.UnknownIdentifier],
  ["fn f(x: I32) : I32 => y; let y = 1I32; f(1)", InterpretTuffReason.UnknownIdentifier],
  ["{ fn f() : I32 => 1; f() } + f()", InterpretTuffReason.UnknownIdentifier],
  ["fn f(x: I32) : I32 => x; f()", InterpretTuffReason.TypeMismatch],
  ["fn f(x: I32) : I32 => x; f(true)", InterpretTuffReason.TypeMismatch],
  ["fn f() : Bool => 1; f()", InterpretTuffReason.TypeMismatch],
  ["fn f(xs: [I32; 2]) : I32 => xs[0]; f([1, 2, 3])", InterpretTuffReason.TypeMismatch],
  ["fn f(x: U8) : U8 => x; f(300)", InterpretTuffReason.Overflow],
  ["fn f() : U8 => 300; 1", InterpretTuffReason.Overflow],
  ["fn f(x: U8) : U8 => x + 1U8; f(255)", InterpretTuffReason.Overflow],
  ["fn f(x: I32, x: I32) : I32 => x; 1", InterpretTuffReason.MalformedExpression],
  ["fn f(x) : I32 => x; 1", InterpretTuffReason.MalformedExpression],
  ["fn f(x: I32) : I32 { x }; 1", InterpretTuffReason.MalformedExpression],
  ["fn f() : I32 => 1 f()", InterpretTuffReason.MalformedExpression],
  ["let fn = 1; fn", InterpretTuffReason.MalformedExpression],
  ["fn f() : I32 => 1; f(1,)", InterpretTuffReason.MalformedExpression],
])("interpretTuff(%p) is an error with reason %p", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason } });
});

test.each<[string, number]>([
  ["fn f(a : I32) : I32 => a; let f = 2; f(1)", 1],
  ["fn f(a : [I32; 2]) : I32 => { let b = a; b[0] }; let x = [1, 2]; f(x)", 1],
])("interpretTuff(%p) returns %p (reviewer-provided)", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  ["fn f(a : I32) : I32 => zz; 1", InterpretTuffReason.UnknownIdentifier],
  ["fn f() : I32 => 1; f", InterpretTuffReason.TypeMismatch],
  ["struct P { x : I32 } fn f(a : [P; 2]) : I32 => { let b = a; let c = a; c[0].x }; f([P { x : 1 }, P { x : 2 }])", InterpretTuffReason.UseAfterMove],
])("interpretTuff(%p) is an error with reason %p (reviewer-provided)", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason } });
});

test("an array of copy elements passed to a fn is copied, so its name stays usable", () => {
  expect(outcomeOf(interpretAndCompileTuff(guarded("let a = [1I32, 2I32]; fn f(xs: [I32; 2]) : I32 => xs[0]; plusI32(f(a), a[0])")))).toMatchObject({ ok: true, value: 2 });
});

test("a fn that returns a copy array leaves the array it returned usable", () => {
  expect(outcomeOf(interpretAndCompileTuff("fn p() : [I32; 1] => [1]; let a = p(); let b = a; a[0]"))).toMatchObject({ ok: true, value: 1 });
});

test.each<[string, number]>([
  ["fn f(n : I32) : I32 => if (n > 0I32) f(n - 1I32) else 3I32; f(5I32)", 3],
  ["fn even(n : I32) : Bool => if (n > 0I32) odd(n - 1I32) else true; fn odd(n : I32) : Bool => if (n > 0I32) even(n - 1I32) else false; if (even(10I32)) 1 else 0", 1],
  ["fn outer() : I32 => { fn g(n : I32) : I32 => if (n > 0I32) g(n - 1I32) else 4I32; g(2I32) }; outer()", 4],
  ["fn a(n : I32) : I32 => if (n > 0I32) { let f = a; f(n - 1I32) } else 3I32; a(2I32)", 3],
  ["fn last<T>(x : T, n : I32) : T => if (n > 0I32) last<T>(x, n - 1I32) else x; last<I32>(7I32, 3I32)", 7],
  ["fn a<T>(x : T, n : I32) : T => if (n > 0I32) b<T>(x, n - 1I32) else x; fn b<T>(x : T, n : I32) : T => a<T>(x, n); a<I32>(9I32, 4I32)", 9],
  // A write that a later fn of the run makes is one that the fn calling it makes.
  ["let mut c = 0I32; fn a(n : I32) : Void => { if (n > 0I32) { b(n - 1I32); } }; fn b(n : I32) : Void => { c = 7I32; a(n); }; a(3I32); c", 7],
  // An inner fn that calls itself hides an outer fn of its name.
  ["fn f(n : I32) : I32 => 1I32; { fn f(n : I32) : I32 => if (n > 0I32) f(n - 1I32) else 2I32; f(1I32) }", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  // A call at or before the place of a fn needs its return type.
  ["fn f(n : I32) => f(n); 1", InterpretTuffReason.UnknownIdentifier],
  ["fn a() : I32 => b(); fn b() => 1I32; a()", InterpretTuffReason.UnknownIdentifier],
  // Any other statement ends the run, as does a second fn of one name.
  ["fn a() : I32 => b(); let x = 1I32; fn b() : I32 => x; a()", InterpretTuffReason.UnknownIdentifier],
  ["fn a() : I32 => b(); fn c() : I32 => 1I32; fn c() : I32 => 2I32; fn b() : I32 => 1I32; a()", InterpretTuffReason.UnknownIdentifier],
])("interpretTuff(%p) is an error with reason %p", (input, reason) => {
  expect(interpretAndCompileTuff(input).match(() => undefined, (error) => error.reason)).toBe(reason);
});

test.each<[string, number]>([
  ["fn P() => { out let v = 3I32; out fn f(n : I32) : I32 => if (n > 0I32) f(n - 1I32) else v; this }; let p = P(); p.f(4I32)", 3],
  ["fn P() => { out fn a(n : I32) : I32 => if (n > 0I32) b(n - 1I32) else 1I32; out fn b(n : I32) : I32 => if (n > 0I32) a(n - 1I32) else 2I32; this }; let p = P(); p.a(3I32)", 2],
  ["fn P() => { fn a(n : I32) : I32 => if (n > 0I32) b(n - 1I32) else 1I32; fn b(n : I32) : I32 => if (n > 0I32) a(n - 1I32) else 2I32; out fn go() : I32 => a(3I32); this }; let p = P(); p.go()", 2],
  ["fn P() => { out let mut v = 0I32; out fn a(n : I32) : Void => { if (n > 0I32) { b(n - 1I32); } }; out fn b(n : I32) : Void => { v = 9I32; a(n); }; this }; let mut p = P(); p.a(3I32); p.v", 9],
  ["module M { out fn f(n : I32) : I32 => if (n > 0I32) f(n - 1I32) else 6I32; } let { f } = M; f(3I32)", 6],
  ["namespace N { out fn f(n : I32) : I32 => if (n > 0I32) g(n - 1I32) else 5I32; out fn g(n : I32) : I32 => f(n); } N::f(3I32)", 5],
])("interpretTuff(%p) of a recursive method or member returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, number]>([
  ["namespace N { fn f(n : I32) : I32 => if (n > 0I32) f(n - 1I32) else 5I32; out fn g() : I32 => f(3I32); } N::g()", 5],
  ["module M { out fn f(n : I32) : I32 => if (n > 0I32) f(n - 1I32) else 6I32; out fn g() : I32 => f(3I32); } let { g } = M; g()", 6],
  // A second fn of one name ends the run, so a fn of the first run calls the first of the two.
  ["fn f() : I32 => 1I32; fn g() : I32 => f(); fn f() : I32 => 2I32; if (g() == 1I32 && f() == 2I32) 3I32 else 0I32", 3],
])("interpretTuff(%p) of recursion within modules and repeated names returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  // A drop takes its value once, so it does not call itself.
  ["struct S { v : I32 } fn drop(S.this) : Void => { drop(S.this); }; 1", InterpretTuffReason.UnknownIdentifier],
])("interpretTuff(%p) of a recursive drop is an error with reason %p", (input, reason) => {
  expect(interpretAndCompileTuff(input).match(() => undefined, (error) => error.reason)).toBe(reason);
});
