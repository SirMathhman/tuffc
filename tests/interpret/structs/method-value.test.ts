import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

test.each<[string, number]>([
  ["fn Point(x : I32, y : I32) => { out fn manhattan() => x + y; this } let rawFunction : (&Point.this) => I32 = Point::manhattan; let pt = Point(3, 4); rawFunction(&pt)", 7],
  ["fn Point(x : I32, y : I32) => { out fn manhattan() => x + y; this } let pt = Point(3, 4); pt.manhattan()", 7],
  ["fn Point(x : I32) => { out let x2 = x; out fn get() => x2; this } let pt = Point(3); let f : (&Point.this) => I32 = Point::get; f(&pt) + pt.get()", 6],
])("interpretTuff(%p) returns %p (a method as a function value)", (input, value) => {
  expect(interpretTuff(input)).toEqual(ok(value));
});

test.each<[string, InterpretTuffReason]>([
  ["fn Point(x : I32) => { out let x2 = x; out fn get() => x2; this } let pt = Point(3); let f : (&Point.this, I32) => I32 = Point::get; 1", InterpretTuffReason.TypeMismatch],
  ["fn Point(x : I32) => { out let x2 = x; out fn get() => x2; this } let f : (&Point.this) => I32 = Point::nope; 1", InterpretTuffReason.MalformedExpression],
])("interpretTuff(%p) is rejected with %p (a method as a function value)", (input, reason) => {
  expect(interpretTuff(input)).toMatchObject({ ok: false, error: { reason } });
});
