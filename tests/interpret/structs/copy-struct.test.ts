import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

test.each<[string, number]>([
  ["copy struct Point { x : I32, y : I32 } let pt = Point { x : 3, y : 4 }; let other = pt; pt.x + other.y", 7],
  ["copy struct Point { mut x : I32, y : I32 } let mut pt = Point { x : 3, y : 4 }; let mut other = pt; other.x = 9; pt.x + other.x", 12],
  ["copy struct P { x : I32 } fn f(p : P) : I32 => p.x; let q = P { x : 5 }; f(q) + q.x", 10],
  ["copy struct P { x : I32 } copy struct Q { p : P, y : Bool } let q = Q { p : P { x : 2 }, y : true }; let r = q; r.p.x", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason, string]>([
  ["struct Point { x : I32, y : I32 } let pt = Point { x : 3, y : 4 }; let other = pt; pt.x", InterpretTuffReason.UseAfterMove, "pt was moved"],
  ["copy struct Bag { xs : [I32; 2] } 1", InterpretTuffReason.MalformedExpression, "which is not copied"],
  ["copy struct R { r : &I32 } 1", InterpretTuffReason.MalformedExpression, "which is not copied"],
  ["struct P { x : I32 } copy struct Q { p : P } 1", InterpretTuffReason.MalformedExpression, "which is not copied"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = interpretTuff(input);
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});
