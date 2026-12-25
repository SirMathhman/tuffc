import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

const OUTER = `
fn Outer() => {
  out fn Inner(out value : I32) => {
    // this is for demo purposes
    out fn get() => value;

    this
  }

  this
}

let outer = Outer();
let result = outer.Inner(100);
`;

test.each<[string, number]>([
  [`${OUTER} result.value`, 100],
  [`${OUTER} result.get()`, 100],
  ["fn P(out v : I32) => { this } P(3).v", 3],
  ["fn P() => { let mut c = 3; out fn bump(&mut this) => { c += 1; }; out fn get() => c; this } let mut p = P(); p.bump(); p.get()", 4],
  ["fn Box<T>(v : T) => { out fn get() => v; this } fn f(b : &Box<I32>) => b.get(); let b : Box<I32> = Box<I32>(2); f(&b)", 2],
  ["let a = [2; 3]; a[0] + a[2]", 4],
  ["let a = [1, 2]; if (a.length == 2USize) 1 else 0", 1],
  ["let i = 1; if (i >= 0) i + 1 else i", 2],
  ["fn f(x : &mut I32) => { *x = 2I32; } let mut n = 0I32; f(&mut n); n", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  ["fn P(v : I32) => { out fn get() => v; this } P(3).v", InterpretTuffReason.TypeMismatch],
  ["fn P() => { let mut c = 0; fn inc(&mut this) => { c += 1; }; out fn bad() => { inc(); 1 }; this } 1", InterpretTuffReason.ImmutableAssignment],
  ["fn f(out x : I32) : I32 => x; 1", InterpretTuffReason.MalformedExpression],
  ["let a = [1; 0]; 1", InterpretTuffReason.MalformedExpression],
])("interpretTuff(%p) is an error with reason %p", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason } });
});

const D = `struct D { v : I32 } let mut n = 0; fn drop(D.this) => { n = n + 1; }`;
const A = `fn A() => { out fn size() : I32 => 1; this }`;

test.each<[string, number]>([
  [`${A} contract P { fn size() : I32; } type A satisfies P; fn f<L : P>(l : &L) : I32 => l.size(); fn g<M : P>(m : &M) : I32 => f(m); let a = A(); g<A>(&a)`, 1],
  [`contract P<T> { fn get() : T; } fn f<T, L : P<T>>(l : &L) : T => l.get(); fn A() => { out fn get() : I32 => 7; this } type A satisfies P<I32>; let a = A(); f<I32, A>(&a)`, 7],
  [`struct D { v : I32 } fn A() => { let d = D { v : 1 }; let e = d; out fn g(d : I32) => d; this } A().g(7)`, 7],
])("interpretTuff(%#) returns %p (reviewer-provided)", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  [`fn A() => { let secret = 5; out fn g() => secret; this } fn B() => { out fn steal(a : &A) => a.secret; this } let a = A(); B().steal(&a)`, InterpretTuffReason.TypeMismatch, "private field"],
  [`fn A() => { let mut secret = 5; out fn g() => secret; this } fn B() => { out fn steal(a : &mut A) : Void => { a.secret = 9; } this } let mut a = A(); let mut b = B(); b.steal(&mut a); a.g()`, InterpretTuffReason.TypeMismatch, "private field"],
  [`fn A() => { let mut x = [1, 2]; out fn set(&mut this) : Void => { x = [3, 4]; }; out fn g(&mut this) : I32 => { let r = &x; set(); r[0] }; this } let mut a = A(); a.g()`, InterpretTuffReason.ReferenceMisuse, ""],
  [`${A} { contract P { fn size() : I32; } type A satisfies P; } contract P { fn zap() : I32; } fn f<L : P>(l : &L) : I32 => l.zap(); let a = A(); if (false) { f(&a); } 1`, InterpretTuffReason.TypeMismatch, ""],
  [`fn W() => { out let mut x = 2; out fn f(&mut this) => { W.this.x = 9; 1 }; this } contract P { fn f() : I32; } type W satisfies P; fn g<L : P>(l : &L) : I32 => l.f(); let w = W(); if (false) { g(&w); } 1`, InterpretTuffReason.TypeMismatch, ""],
  [`${D} fn A() => { let d = D { v : 1 }; out fn get() => d; this } { let a = A(); let x = a.get(); let y = a.get(); } n`, InterpretTuffReason.UseAfterMove, ""],
  [`fn A() => { out let mut n = 0; out fn bump(&mut this) : Void => { n = n + 1; }; out fn Mk() => { bump(); this }; this } let mut a = A(); if (false) { a.Mk(); } 1`, InterpretTuffReason.ImmutableAssignment, ""],
  [`${A} contract P { fn size() : I32; } type A ) ) ( 5 satisfies P; 1`, InterpretTuffReason.MalformedExpression, ""],
  [`${D} let f = (d : D) => 1; let r = &n; f(D { v : 1 }); *r`, InterpretTuffReason.ReferenceMisuse, ""],
  [`fn A(k : I32) => { let s = k; out fn g() => s; this } let a = A(1); let b = A(2); a == b`, InterpretTuffReason.TypeMismatch, "private"],
  [`${A} contract P { fn size() : I32; } fn unused() : I32 => { type A satisfies P; 0 } 1`, InterpretTuffReason.MalformedExpression, ""],
])("interpretTuff(%#) is an error with reason %p (reviewer-provided)", (input, reason, cause) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason, cause: expect.stringContaining(cause) } });
});

test("satisfies in a closure body is not beside its struct-fn", () => {
  const result = outcomeOf(interpretAndCompileTuff(`${A} contract P { fn size() : I32; } let f = () => { type A satisfies P; 0 }; 1`));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
});

test("an array repeated from a copy array is copy, as in Rust", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x = [1]; let a = [x; 2]; 1"))).toMatchObject({ ok: true, value: 1 });
});
