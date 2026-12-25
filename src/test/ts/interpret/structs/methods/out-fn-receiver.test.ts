import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../../guards.ts";
import { outcomeOf } from "../../../outcome.ts";

test.each<[string, number]>([
  ["fn Wrapper() => { out fn get(&Wrapper.this) => 100; this } let wrapper : Wrapper = Wrapper(); wrapper.get()", 100],
  ["fn W() => { out let x : I32 = 2; out fn f(&W.this) => W.this.x; out let y : I32 = 5; this } let w : W = W(); w.f()", 2],
  ["fn W() => { out let x : I32 = 2; out fn f(&W.this) => W.this.z; out let z : I32 = 5; this } let w : W = W(); w.f()", 5],
  ["fn W() => { fn plusI32(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } if (b <= 0I32 && a >= I32::MIN - b) { return a + b; } 0I32 } out let x : I32 = 2; out fn f(&W.this, out k : I32) => plusI32(W.this.x, k); this } let w : W = W(); w.f(10)", 12],
  ["fn W() => { out let mut x : I32 = 2; out fn f(&mut W.this) => { W.this.x = 9; 1 }; this } let mut w : W = W(); w.f(); w.x", 9],
  ["fn W() => { out let x : I32 = 2; out fn f(W.this) => W.this.x; this } let w : W = W(); w.f()", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  ["fn W() => { out let x : I32 = 2; out fn f(W.this) => W.this.x; this } let w : W = W(); w.f(); w.x", InterpretTuffReason.UseAfterMove, "w was moved"],
  ["fn W() => { out let mut x : I32 = 2; out fn f(&mut W.this) => { W.this.x = 9; 1 }; this } let w : W = W(); w.f()", InterpretTuffReason.ImmutableAssignment, "is not mut and does not reach"],
  ["fn W() => { out let x : I32 = 2; out fn f(&W.this) => { W.this.x = 9; 1 }; this } let w : W = W(); 1", InterpretTuffReason.ImmutableAssignment, "holds a shared reference"],
  ["fn W() => { out let x : I32 = 2; out fn f(&W.this) => W.this.q; this } let w : W = W(); w.f()", InterpretTuffReason.TypeMismatch, "has no field of that name"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test.each<[string, InterpretTuffReason, string]>([
  ["fn W() => { out let x = 1I32; fn inner() => { out fn g(&W.this) => 3I32; this }; this }", InterpretTuffReason.MalformedExpression, "is not the fn \"inner\""],
  ["fn W() => { out let x = 1I32; out fn g(&W.this) => { out let q = 2I32; 1I32 }; this }; let w = W(); w.g()", InterpretTuffReason.MalformedExpression, "inside an out fn body, which exports nothing"],
  ["struct W { x : I32 } fn f() : W => { out fn a(&W.this) => 1I32; W { x : 2 } }; f().x", InterpretTuffReason.MalformedExpression, "is in a fn with a declared return type"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test("a chain of 12 nested fns, each with a receiver out fn, is checked in time that does not grow exponentially", () => {
  const nest = (depth: number): string => (depth === 0 ? "" : `fn N${depth}() => { out let x = 1I32; out fn g(&N${depth}.this) => N${depth}.this.x; ${nest(depth - 1)} this }; `);
  const source = `${nest(12)}let w : N12 = N12(); w.g()`;
  const started = performance.now();
  const result = outcomeOf(interpretAndCompileTuff(guarded(source)));
  const elapsed = performance.now() - started;
  expect(result).toEqual({ ok: true, value: 1 });
  expect(elapsed).toBeLessThan(1000);
});
