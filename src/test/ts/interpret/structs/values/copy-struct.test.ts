import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../../guards.ts";
import { outcomeOf } from "../../../outcome.ts";

test.each<[string, number]>([
  ["copy struct Point { x : I32, y : I32 } let pt = Point { x : 3, y : 4 }; let other = pt; plusI32(pt.x, other.y)", 7],
  ["copy struct Point { mut x : I32, y : I32 } let mut pt = Point { x : 3, y : 4 }; let mut other = pt; other.x = 9; plusI32(pt.x, other.x)", 12],
  ["copy struct P { x : I32 } fn f(p : P) : I32 => p.x; let q = P { x : 5 }; plusI32(f(q), q.x)", 10],
  ["copy struct P { x : I32 } copy struct Q { p : P, y : Bool } let q = Q { p : P { x : 2 }, y : true }; let r = q; r.p.x", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  ["struct Point { x : I32, y : I32 } let pt = Point { x : 3, y : 4 }; let other = pt; pt.x", InterpretTuffReason.UseAfterMove, "pt was moved"],
  ["copy struct Bag { xs : [I32; 2] } 1", InterpretTuffReason.MalformedExpression, "which is not copied"],
  ["copy struct R { r : &I32 } 1", InterpretTuffReason.MalformedExpression, "which is not copied"],
  ["struct P { x : I32 } copy struct Q { p : P } 1", InterpretTuffReason.MalformedExpression, "which is not copied"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test.each<[string, number]>([
  ["copy struct G<T> { x : I32 } let g = G<I32> { x : 1 }; let h = g; g.x", 1],
  ["copy struct G<T> { x : I32 } copy struct H { g : G<I32> } let h = H { g : G<I32> { x : 1 } }; let i = h; h.g.x", 1],
  ["copy struct P { x : I32 } namespace N { out copy struct Q { p : P } } let q = N::Q { p : P { x : 1 } }; let r = q; q.p.x", 1],
])("a copy struct stays copied in %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test("a namespace can declare a copy struct", () => {
  expect(outcomeOf(interpretAndCompileTuff("namespace N { out copy struct P { x : I32 } } let p = N::P { x : 1 }; let q = p; p.x"))).toEqual({ ok: true, value: 1 });
});

test("a rejected field says how to fix it", () => {
  expect(outcomeOf(interpretAndCompileTuff("copy struct Bag { xs : [I32; 2] } 1"))).toMatchObject({ ok: false, error: { fix: expect.stringContaining("remove copy") } });
});
