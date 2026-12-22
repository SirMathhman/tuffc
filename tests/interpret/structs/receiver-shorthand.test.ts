import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

test.each<[string, number]>([
  ["fn Wrapper() => { out fn get(&this) => 100; this } let wrapper = Wrapper(); wrapper.get()", 100],
  ["fn Wrapper() => { out let a = 1I32; out fn get(this) => Wrapper.this.a; this } let w = Wrapper(); w.get()", 1],
  ["fn Wrapper() => { out let mut a = 1I32; out fn set(&mut this) : Void => { Wrapper.this.a = 5I32; }; this } let mut w = Wrapper(); w.set(); w.a", 5],
  ["fn Wrapper() => { out let a = 1I32; out fn add(&this, out n : I32) => Wrapper.this.a + n; this } let w = Wrapper(); w.add(2I32)", 3],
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
  expect(interpretTuff(input)).toEqual(ok(value));
});

test("a receiver shorthand outside a struct fn is rejected", () => {
  const result = interpretTuff("namespace N { out fn get(&this) => 100; } N::get()");
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression, cause: expect.stringContaining("no enclosing struct") } });
});
