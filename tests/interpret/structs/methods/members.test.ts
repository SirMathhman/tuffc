import { expect, test } from "bun:test";
import { interpretTuff } from "../../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../../src/diagnostics/result.ts";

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
  ["let a = [1, 2]; a.length", 2],
  ["let i = 1; if (i >= 0) i + 1 else i", 2],
  ["fn f(x : &mut I32) => { *x = 2I32; } let mut n = 0I32; f(&mut n); n", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason]>([
  ["fn P(v : I32) => { out fn get() => v; this } P(3).v", InterpretTuffReason.TypeMismatch],
  ["fn P() => { let mut c = 0; fn inc(&mut this) => { c += 1; }; out fn bad() => { inc(); 1 }; this } 1", InterpretTuffReason.ImmutableAssignment],
  ["fn f(out x : I32) : I32 => x; 1", InterpretTuffReason.MalformedExpression],
  ["let x = [1]; let a = [x; 2]; 1", InterpretTuffReason.TypeMismatch],
  ["let a = [1; 0]; 1", InterpretTuffReason.MalformedExpression],
  ["let a = [1; 2000000]; 1", InterpretTuffReason.LoopLimit],
])("interpretTuff(%p) is an error with reason %p", (input, reason) => {
  expect(interpretTuff(input)).toMatchObject({ ok: false, error: { reason } });
});
