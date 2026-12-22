import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

test.each<[string, number]>([
  ["fn Wrapper() => { out fn get(&Wrapper.this) => 100; this } let wrapper : Wrapper = Wrapper(); wrapper.get()", 100],
  ["fn W() => { out let x : I32 = 2; out fn f(&W.this) => W.this.x; out let y : I32 = 5; this } let w : W = W(); w.f()", 2],
  ["fn W() => { out let x : I32 = 2; out fn f(&W.this) => W.this.z; out let z : I32 = 5; this } let w : W = W(); w.f()", 5],
  ["fn W() => { out let x : I32 = 2; out fn f(&W.this, out k : I32) => W.this.x + k; this } let w : W = W(); w.f(10)", 12],
  ["fn W() => { out let mut x : I32 = 2; out fn f(&mut W.this) => { W.this.x = 9; 1 }; this } let mut w : W = W(); w.f(); w.x", 9],
  ["fn W() => { out let x : I32 = 2; out fn f(W.this) => W.this.x; this } let w : W = W(); w.f()", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason, string]>([
  ["fn W() => { out let x : I32 = 2; out fn f(W.this) => W.this.x; this } let w : W = W(); w.f(); w.x", InterpretTuffReason.UseAfterMove, "w was moved"],
  ["fn W() => { out let mut x : I32 = 2; out fn f(&mut W.this) => { W.this.x = 9; 1 }; this } let w : W = W(); w.f()", InterpretTuffReason.ImmutableAssignment, "is not mut and does not reach"],
  ["fn W() => { out let x : I32 = 2; out fn f(&W.this) => { W.this.x = 9; 1 }; this } let w : W = W(); 1", InterpretTuffReason.ImmutableAssignment, "holds a shared reference"],
  ["fn W() => { out let x : I32 = 2; out fn f(&W.this) => W.this.q; this } let w : W = W(); w.f()", InterpretTuffReason.TypeMismatch, "has no field of that name"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = interpretTuff(input);
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});
