import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../../guards.ts";
import { outcomeOf } from "../../../outcome.ts";

test.each<[string, number]>([
  ["fn Wrapper() => { out fn get(&this) => 100; this } let wrapper = Wrapper(); wrapper.get()", 100],
  ["fn Wrapper() => { out let a = 1I32; out fn get(this) => Wrapper.this.a; this } let w = Wrapper(); w.get()", 1],
  ["fn Wrapper() => { out let mut a = 1I32; out fn set(&mut this) : Void => { Wrapper.this.a = 5I32; }; this } let mut w = Wrapper(); w.set(); w.a", 5],
  ["fn Wrapper() => { fn plusI32(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } if (b <= 0I32 && a >= I32::MIN - b) { return a + b; } 0I32 } out let a = 1I32; out fn add(&this, out n : I32) => plusI32(Wrapper.this.a, n); this } let w = Wrapper(); w.add(2I32)", 3],
  // Inside a method the name of its struct is a type. A bare this is the scope of the method, not the struct.
  ["fn Wrapper() => { out fn get(this) => Wrapper.this is Wrapper; this } let w = Wrapper(); w.get()", 1],
  ["fn Wrapper() => { out fn get(this) => this is Wrapper; this } let w = Wrapper(); w.get()", 0],
  ["fn Wrapper() => { out fn get(&this) => Wrapper.this is &Wrapper; this } let w = Wrapper(); w.get()", 1],
  // The type may be written as a receiver is, and the answer follows the receiver that was declared.
  ["fn Wrapper() => { out fn get(this) => Wrapper.this is Wrapper.this; this } let mut w = Wrapper(); w.get()", 1],
  ["fn Wrapper() => { out fn get(this) => Wrapper.this is &Wrapper.this; this } let mut w = Wrapper(); w.get()", 0],
  ["fn Wrapper() => { out fn get(&this) => Wrapper.this is &Wrapper.this; this } let mut w = Wrapper(); w.get()", 1],
  ["fn Wrapper() => { out fn get(&this) => Wrapper.this is &mut Wrapper.this; this } let mut w = Wrapper(); w.get()", 0],
  ["fn Wrapper() => { out fn get(&mut this) => Wrapper.this is &Wrapper.this; this } let mut w = Wrapper(); w.get()", 1],
  ["fn Wrapper() => { out fn get(&mut this) => Wrapper.this is &mut Wrapper.this; this } let mut w = Wrapper(); w.get()", 1],
])("interpretTuff(%p) returns %p (a receiver shorthand)", (input, value) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: value });
});

test("a receiver shorthand outside a struct fn is rejected", () => {
  const result = outcomeOf(interpretAndCompileTuff("namespace N { out fn get(&this) => 100; } N::get()"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression, cause: expect.stringContaining("no enclosing struct") } });
});

test.each<[string, number]>([
  // A method has a path whether or not its receiver is written.
  ["fn W() => { out let mut a = 1I32; out fn g(&this) => W.this.a; this } let w = W(); W::g(&w)", 1],
  ["fn W() => { out let a = 1I32; out fn g(this) => W.this.a; this } let w = W(); W::g(w)", 1],
  // A parameter read through the receiver is a field of the struct.
  ["fn P(x : I32) => { out fn g(&this) => P.this.x; this } let p = P(3); p.g()", 3],
])("interpretTuff(%p) returns %p (a method with a written receiver)", (input, value) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: value });
});

test("the path of a method that takes &mut this says that it changes the struct", () => {
  const result = outcomeOf(interpretAndCompileTuff("fn W() => { out let mut a = 1I32; out fn g(&mut this) : Void => { W.this.a = 2I32; }; this } let f = W::g; 1"));
  expect(result).toMatchObject({ ok: false, error: { cause: expect.stringContaining("changes the struct") } });
});

test("a shorthand with no enclosing struct says where to declare the out fn", () => {
  const result = outcomeOf(interpretAndCompileTuff("namespace N { out fn get(&this) => 100; } 1"));
  expect(result).toMatchObject({ ok: false, error: { fix: expect.stringContaining("ends in this") } });
});
