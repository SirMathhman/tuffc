import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../../guards.ts";
import { outcomeOf } from "../../../outcome.ts";

const POINT = "struct Point { x : I32, y : I32 } ";
const EQ = "fn eq(&Point.this, other : &Point) => (*Point.this).x == (*other).x && (*Point.this).y == (*other).y; ";
const PAIR = "let first = Point { x : 3, y : 4 }; let second = Point { x : 3, y : 4 }; ";

test.each<[string, number]>([
  [`${POINT}${EQ}${PAIR}first == second`, 1],
  [`${POINT}${PAIR}first == second`, 1],
  [`${POINT}${PAIR}first != second`, 0],
  [`${POINT}${EQ}${PAIR}first != second`, 0],
  [`${POINT}${EQ}${PAIR}let same = first == second; plusI32(first.x, second.y)`, 7],
  ["struct Point { x : I32, y : I32 } struct Line { a : Point, b : Point } let l = Line { a : Point { x : 1, y : 2 }, b : Point { x : 3, y : 4 } }; let m = Line { a : Point { x : 1, y : 2 }, b : Point { x : 3, y : 4 } }; l == m", 1],
  ["struct Point { x : I32, y : I32 } struct Line { a : Point, b : Point } let l = Line { a : Point { x : 1, y : 2 }, b : Point { x : 3, y : 4 } }; let m = Line { a : Point { x : 1, y : 9 }, b : Point { x : 3, y : 4 } }; l != m", 1],
  ["struct E {} let a = E {}; let b = E {}; a == b", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  ["struct Bag { xs : [I32; 2] } let a = Bag { xs : [1, 2] }; let b = Bag { xs : [1, 2] }; a == b", InterpretTuffReason.TypeMismatch, "field xs is an array"],
  [`${POINT}fn eq(Point.this, other : Point) => true; ${PAIR}first == second`, InterpretTuffReason.TypeMismatch, "== is used with a struct Point"],
  [`${POINT}fn eq(&Point.this, other : &Point) => Point.this.x; ${PAIR}first == second`, InterpretTuffReason.TypeMismatch, "where a boolean is required"],
  [`${POINT}${PAIR}let v = (*first).x; 0`, InterpretTuffReason.ReferenceMisuse, "is not a reference"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

const WRITES_N = "fn eq(&Point.this, other : &Point) => { n = n + 1; true }; ";
const WRITES_U = "fn eq(&Point.this, other : &Point) => { u = true; true }; ";

test.each<[string, InterpretTuffReason]>([
  [`${POINT}let mut n = 0; let r = &n; ${WRITES_N}${PAIR}let q = first == second; *r`, InterpretTuffReason.ReferenceMisuse],
  [`${POINT}let mut u : I32 | Bool = 1; ${WRITES_U}${PAIR}fn g() : Bool => first == second; if (u is I32) { let q = g(); u + 1 } else 0`, InterpretTuffReason.ImmutableAssignment],
])("interpretTuff(%p) treats == as its call", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason } });
});

test.each([
  `${POINT}fn eq(l : &Point, r : &Point) : Bool => true; ${PAIR}first == second`,
  `${POINT}fn eq<T>(&Point.this, other : &Point) => true; ${PAIR}first == second`,
])("interpretTuff(%p) does not use that eq", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch, cause: expect.stringContaining("== is used with a struct Point") } });
});

test("a non-name operand is told to use a name", () => {
  const result = outcomeOf(interpretAndCompileTuff(`${POINT}${EQ}${PAIR}first == Point { x : 3, y : 4 }`));
  expect(result).toMatchObject({ ok: false, error: { fix: expect.stringContaining("bind each side to a name") } });
});

test("each struct keeps its own eq", () => {
  const input = "struct A { v : I32 } struct B { v : I32 } fn eq(&A.this, other : &A) => true; fn eq(&B.this, other : &B) => true; let a = A { v : 1 }; a == a";
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: 1 });
});

test("a field is read through two references", () => {
  expect(outcomeOf(interpretAndCompileTuff(`${POINT}let p = Point { x : 3, y : 4 }; let r = &p; let rr = &r; (**rr).x`))).toEqual({ ok: true, value: 3 });
});

test("== reads its operands even when there are no fields", () => {
  const input = "struct E {} let a = E {}; let b = E {}; fn t(p : E) : I32 => 1; let q = t(a); a == b";
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.UseAfterMove } });
});

test("a comparison of too many nested fields is refused", () => {
  const levels = Array.from({ length: 20 }, (_, i) => `struct A${i + 1} { a : A${i}, b : A${i} } `).join("");
  const input = `struct A0 {} ${levels}fn f(p : A20, q : A20) : Bool => p == q; 1`;
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch, cause: expect.stringContaining("too many nested fields") } });
});

const TWO = "struct A { v : I32 } struct B { v : I32 } ";

test.each<[string, number]>([
  [`${TWO}fn eq(&B.this, other : &B) => true; let a = A { v : 1 }; let c = A { v : 2 }; a == c`, 0],
  [`${TWO}fn eq(&A.this, other : &A) => true; fn eq(&B.this, other : &B) => false; let a = A { v : 1 }; let c = A { v : 2 }; a == c`, 1],
])("each struct has its own eq: %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test("two different structs are told to match", () => {
  const input = "struct P { x : I32 } struct Q { x : I32 } let a = P { x : 1 }; let c = Q { x : 1 }; a == c";
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { fix: expect.stringContaining("same struct type") } });
});
