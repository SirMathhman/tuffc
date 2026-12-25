import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../../guards.ts";
import { outcomeOf } from "../../../outcome.ts";

const POINT = "struct Point { x : I32, y : I32 } ";

test.each<[string, number]>([
  [`${POINT}fn manhattan(&Point.this) => plusI32(Point.this.x, Point.this.y); let point = Point { x : 3, y : 4 }; point.manhattan()`, 7],
  [`${POINT}fn manhattan(&Point.this) => plusI32(Point.this.x, Point.this.y); let point = Point { x : 3, y : 4 }; let a = point.manhattan(); plusI32(point.x, a)`, 10],
  [`${POINT}fn manhattan(&Point.this) => plusI32(Point.this.x, Point.this.y); let point = Point { x : 3, y : 4 }; plusI32(point.manhattan(), point.manhattan())`, 14],
  [`${POINT}fn get(&Point.this, k : I32) => plusI32(Point.this.x, k); let point = Point { x : 3, y : 4 }; point.get(10)`, 13],
  [`${POINT}fn manhattan(&Point.this) => plusI32(Point.this.x, Point.this.y); let point = Point { x : 3, y : 4 }; manhattan(&point)`, 7],
  [`${POINT}let z = 5I32; fn f(&Point.this) => plusI32(Point.this.x, z); let point = Point { x : 3, y : 4 }; point.f()`, 8],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  [`${POINT}fn manhattan(&Point.this) => plusI32(Point.this.x, Point.this.y); let point = Point { x : 3, y : 4 }; let p2 = point; point.manhattan()`, InterpretTuffReason.UseAfterMove, "point was moved"],
  [`${POINT}fn manhattan(&Point.this) => Point.this.x; let point = Point { x : 3, y : 4 }; point.nope()`, InterpretTuffReason.UnknownIdentifier, "point.nope"],
  [`${POINT}fn manhattan(&Point.this) => z; let point = Point { x : 3, y : 4 }; point.manhattan()`, InterpretTuffReason.UnknownIdentifier, "no binding named \"z\""],
  [`${POINT}fn manhattan(&Point.this) => Point.this; let point = Point { x : 3, y : 4 }; point.manhattan()`, InterpretTuffReason.TypeMismatch, "is a reference, which a method cannot return"],
  [`${POINT}fn manhattan(&Point.this) => Point.this.x; let point = Point { x : 3, y : 4 }; point.manhattan(1)`, InterpretTuffReason.TypeMismatch, "takes 0 arguments, but the call passes 1"],
  [`${POINT}fn f(&Point.this) => Point.this.x; let p = Point { x : 3, y : 4 }; p.f(1)`, InterpretTuffReason.TypeMismatch, "takes 0 arguments, but the call passes 1"],
  [`${POINT}fn f(&Point.this) : Bool => Point.this.x; let p = Point { x : 3, y : 4 }; p.f()`, InterpretTuffReason.TypeMismatch, "the body of \"f\" is"],
  ["fn Pt() => { out let x = 1U8; out fn f() => 2U8; this }; fn f(&Pt.this) => Pt.this.x; let p = Pt(); p.f()", InterpretTuffReason.MalformedExpression, "already has a method named \"f\""],
  [`${POINT}fn set(&Point.this) => { Point.this.x = 5; 1 }; 1`, InterpretTuffReason.ImmutableAssignment, "shared reference, so its fields cannot be assigned"],
  [`${POINT}fn manhattan(&Point.this, k : I32) => plusI32(Point.this.x, k); let point = Point { x : 3, y : 4 }; manhattan(point)`, InterpretTuffReason.TypeMismatch, "takes 2 arguments, but the call passes 1"],
  [`${POINT}fn manhattan(&Point.this) => Point.this.x; let point = Point { x : 3, y : 4 }; point.manhattan(); manhattan()`, InterpretTuffReason.TypeMismatch, "takes 1 argument"],
  [`${POINT}fn manhattan(&Nope.this) => 1; 1`, InterpretTuffReason.MalformedExpression, "where a type is required"],
  [`${POINT}fn manhattan(&Point.this, &Point.this) => 1; 1`, InterpretTuffReason.MalformedExpression, "found \"&\" at line 1, column 61"],
  [`${POINT}fn manhattan(&Point.this) => Point.this.x; let point = Point { x : 3, y : 4 }; Point.this.x`, InterpretTuffReason.UnknownIdentifier, "Point.this"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

const MUT_POINT = "struct Point { mut x : I32, y : I32 } ";

test.each<[string, number]>([
  [`${POINT}fn f(Point.this) => plusI32(Point.this.x, Point.this.y); let p = Point { x : 3, y : 4 }; p.f()`, 7],
  [`${MUT_POINT}fn set(&mut Point.this) => { Point.this.x = 5; 1 }; let mut p = Point { x : 3, y : 4 }; p.set(); p.x`, 5],
  [`${MUT_POINT}fn set(&mut Point.this) => { Point.this.x = 5; 1 }; let mut p = Point { x : 3, y : 4 }; set(&mut p); p.x`, 5],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  [`${POINT}fn f(Point.this) => Point.this.x; let p = Point { x : 3, y : 4 }; p.f(); p.x`, InterpretTuffReason.UseAfterMove, "p was moved"],
  [`${MUT_POINT}fn set(&mut Point.this) => { Point.this.x = 5; 1 }; let p = Point { x : 3, y : 4 }; p.set()`, InterpretTuffReason.ImmutableAssignment, "is not mut and does not reach"],
  [`${MUT_POINT}fn set(Point.this) => { Point.this.x = 5; 1 }; 1`, InterpretTuffReason.ImmutableAssignment, "which is the struct value itself, so its fields cannot be assigned"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test.each<[string, number]>([
  [`${POINT}fn get(Point.this) => Point.this.x; let p = Point { x : 3, y : 4 }; let q = p.get(); q`, 3],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  [`${POINT}fn get(Point.this) => Point.this.x; let p = Point { x : 3, y : 4 }; let q = p.get(); p.get()`, InterpretTuffReason.UseAfterMove, "p was moved"],
  [`${MUT_POINT}fn get(&Point.this) => { let mut q = Point.this; q.x = 2; 1 }; let p = Point { x : 3, y : 4 }; p.get()`, InterpretTuffReason.ImmutableAssignment, "holds a shared reference, so the struct it reaches cannot be assigned"],
  [`${MUT_POINT}fn set(&mut Point.this) => { Point.this.x = 5; 1 }; let p = Point { x : 3, y : 4 }; p.set()`, InterpretTuffReason.ImmutableAssignment, "is not mut and does not reach"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test("a write through a shared receiver's let copy is refused when checked, not when called", () => {
  const result = outcomeOf(interpretAndCompileTuff(`${MUT_POINT}fn get(&Point.this) => { let mut q = Point.this; q.x = 2; 1 }; 1`));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.ImmutableAssignment } });
  if (!result.ok) expect(result.error.file).toContain("check");
});
