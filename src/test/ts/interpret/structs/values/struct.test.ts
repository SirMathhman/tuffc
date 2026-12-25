import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../../guards.ts";
import { outcomeOf } from "../../../outcome.ts";

const POINT = "struct P { x : I32, y : I32 } ";
const MUTABLE = "struct P { mut x : I32, y : I32 } ";
const LINE = "struct P { mut x : I32 } struct L { mut a : P, b : P } ";

test.each<[string, number]>([
  ["struct P { } 1", 1],
  ["struct Point { x : I32, y : I32 } let pt : Point = Point { x : 3, y : 4 }; plusI32(pt.x, pt.y)", 7],
  [`${POINT}let p = P { y : 4, x : 3 }; p.x`, 3],
  [`${POINT}P { x : 1, y : 2 }.y`, 2],
  [`${POINT}fn make(n : I32) : P => P { x : n, y : n }; fn sum(p : P) : I32 => plusI32(p.x, p.y); sum(make(3))`, 6],
  [`${POINT}let p = P { x : 1, y : 2 }; let a = p.x; let b = p; plusI32(a, b.y)`, 3],
  [`${POINT}let p = P { x : 1, y : 2 }; p is P`, 1],
  [`${POINT}let ps : [P; 2] = [P { x : 1, y : 2 }, P { x : 3, y : 4 }]; ps[1].x`, 3],
  ["struct B { xs : [I32; 2], on : Bool } let b = B { xs : [5, 6], on : true }; if (b.on) b.xs[1] else 0I32", 6],
  [`${LINE}let l = L { a : P { x : 1 }, b : P { x : 2 } }; plusI32(l.a.x, l.b.x)`, 3],
  [`${MUTABLE}let mut p = P { x : 1, y : 2 }; p.x = 5; plusI32(p.x, p.y)`, 7],
  [`${LINE}let mut l = L { a : P { x : 1 }, b : P { x : 2 } }; l.a.x = 9; l.a.x`, 9],
  [`${MUTABLE}let mut ps = [P { x : 1, y : 2 }]; ps[0].x = 8; ps[0].x`, 8],
  [`${MUTABLE}let mut p = P { x : 1, y : 2 }; if (true) p.x = 4; p.x`, 4],
  [`${POINT}let p = P { x : 1, y : 2 }; let r = &p; plusI32(r.x, r.y)`, 3],
  [`${MUTABLE}let mut p = P { x : 1, y : 2 }; let r = &mut p; r.x = 6; p.x`, 6],
  ["struct B { mut xs : [I32; 1] } let mut b = B { xs : [1] }; let a = b.xs; b.xs = [a[0]]; b.xs[0]", 1],
  ["let x = { struct Q { v : I32 } Q { v : 4 }.v }; x", 4],
  [`${POINT}let p = P { x : 1, y : 2 }; match (p.x) { case 1 => 10; case _ => 0; }`, 10],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  [`${POINT}let p = P { x : 1, y : 2 }; let q = p; p.x`, InterpretTuffReason.UseAfterMove],
  [`${POINT}fn f(p : P) : I32 => p.x; let p = P { x : 1, y : 2 }; plusI32(f(p), p.x)`, InterpretTuffReason.UseAfterMove],
  [`${LINE}let l = L { a : P { x : 1 }, b : P { x : 2 } }; let a = l.a; l.b.x`, InterpretTuffReason.UseAfterMove],
  [`${MUTABLE}let p = P { x : 1, y : 2 }; p.x = 5; p.x`, InterpretTuffReason.ImmutableAssignment],
  [`${MUTABLE}let mut p = P { x : 1, y : 2 }; p.y = 5; p.y`, InterpretTuffReason.ImmutableAssignment],
  [`${LINE}let mut l = L { a : P { x : 1 }, b : P { x : 2 } }; l.b.x = 9; 1`, InterpretTuffReason.ImmutableAssignment],
  [`${MUTABLE}let mut p = P { x : 1, y : 2 }; let r = &p; r.x = 6; p.x`, InterpretTuffReason.ImmutableAssignment],
  [`${MUTABLE}let mut p = P { x : 1, y : 2 }; let r = &mut p; r.y = 6; p.y`, InterpretTuffReason.ImmutableAssignment],
  [`${MUTABLE}let mut p = P { x : 1, y : 2 }; p.x = true; 1`, InterpretTuffReason.TypeMismatch],
  [`${POINT}P { x : true, y : 2 }.x`, InterpretTuffReason.TypeMismatch],
  [`${POINT}let p = P { x : 1, y : 2 }; p.z`, InterpretTuffReason.TypeMismatch],
  [`${POINT}let p = P { x : 1, y : 2 }; p + 1`, InterpretTuffReason.TypeMismatch],
  [`${POINT}P { x : 1, y : 2 }`, InterpretTuffReason.TypeMismatch],
  ["struct B { v : U8 } B { v : 300 }.v", InterpretTuffReason.Overflow],
  [`${POINT}P { x : 1 }.x`, InterpretTuffReason.MalformedExpression],
  [`${POINT}P { x : 1, y : 2, z : 3 }.x`, InterpretTuffReason.MalformedExpression],
  [`${POINT}P { x : 1, x : 2 }.x`, InterpretTuffReason.MalformedExpression],
  ["Q { v : 1 }.v", InterpretTuffReason.MalformedExpression],
  ["struct P { x : P } 1", InterpretTuffReason.MalformedExpression],
  ["struct P { x : I32, x : I32 } 1", InterpretTuffReason.MalformedExpression],
  [`${POINT}struct P { x : I32 } 1`, InterpretTuffReason.MalformedExpression],
  ["{ struct Q { v : I32 } 1 } + Q { v : 1 }.v", InterpretTuffReason.MalformedExpression],
  ["let struct = 1; struct", InterpretTuffReason.MalformedExpression],
])("interpretTuff(%p) fails with %p", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason } });
});

test.each<[string, string]>([
  ["struct Point { mut x : I32, y : I32 } let pt : Point = Point { x : 3, y : 4 }; pt.x = 5; pt.x", "elements"],
  ["struct Point { mut x : I32 } let mut p = Point { x : 1 }; let r = &p; r.x = 2; r.x", "array"],
])("the error of %p does not speak of %p", (input, word) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));

  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.ImmutableAssignment } });
  expect(result.ok ? "" : result.error.cause).not.toContain(word);
});

test("a variable may share the name of a struct", () => {
  expect(outcomeOf(interpretAndCompileTuff("struct Point { x : I32 } let Point = 1; Point"))).toEqual({ ok: true, value: 1 });
});
