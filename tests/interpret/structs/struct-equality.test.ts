import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

const POINT = "struct Point { x : I32, y : I32 } ";
const EQ = "fn eq(&Point.this, other : &Point) => (*Point.this).x == (*other).x && (*Point.this).y == (*other).y; ";
const PAIR = "let first = Point { x : 3, y : 4 }; let second = Point { x : 3, y : 4 }; ";

test.each<[string, number]>([
  [`${POINT}${EQ}${PAIR}first == second`, 1],
  [`${POINT}${PAIR}first == second`, 1],
  [`${POINT}${PAIR}first != second`, 0],
  [`${POINT}${EQ}${PAIR}first != second`, 0],
  [`${POINT}${EQ}${PAIR}let same = first == second; first.x + second.y`, 7],
  ["struct Point { x : I32, y : I32 } struct Line { a : Point, b : Point } let l = Line { a : Point { x : 1, y : 2 }, b : Point { x : 3, y : 4 } }; let m = Line { a : Point { x : 1, y : 2 }, b : Point { x : 3, y : 4 } }; l == m", 1],
  ["struct Point { x : I32, y : I32 } struct Line { a : Point, b : Point } let l = Line { a : Point { x : 1, y : 2 }, b : Point { x : 3, y : 4 } }; let m = Line { a : Point { x : 1, y : 9 }, b : Point { x : 3, y : 4 } }; l != m", 1],
  ["struct E {} let a = E {}; let b = E {}; a == b", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason, string]>([
  ["struct Bag { xs : [I32; 2] } let a = Bag { xs : [1, 2] }; let b = Bag { xs : [1, 2] }; a == b", InterpretTuffReason.TypeMismatch, "field xs is an array"],
  [`${POINT}fn eq(Point.this, other : Point) => true; ${PAIR}first == second`, InterpretTuffReason.TypeMismatch, "== is used with a struct Point"],
  [`${POINT}fn eq(&Point.this, other : &Point) => Point.this.x; ${PAIR}first == second`, InterpretTuffReason.TypeMismatch, "where a boolean is required"],
  [`${POINT}${PAIR}(*first).x`, InterpretTuffReason.ReferenceMisuse, "is not a reference"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = interpretTuff(input);
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

const WRITES_N = "fn eq(&Point.this, other : &Point) => { n = n + 1; true }; ";
const WRITES_U = "fn eq(&Point.this, other : &Point) => { u = true; true }; ";

test.each<[string, InterpretTuffReason]>([
  [`${POINT}let mut n = 0; let r = &n; ${WRITES_N}${PAIR}let q = first == second; *r`, InterpretTuffReason.ReferenceMisuse],
  [`${POINT}let mut u : I32 | Bool = 1; ${WRITES_U}${PAIR}fn g() : Bool => first == second; if (u is I32) { let q = g(); u + 1 } else 0`, InterpretTuffReason.ImmutableAssignment],
])("interpretTuff(%p) treats == as its call", (input, reason) => {
  expect(interpretTuff(input)).toMatchObject({ ok: false, error: { reason } });
});

test.each([
  `${POINT}fn eq(l : &Point, r : &Point) : Bool => true; ${PAIR}first == second`,
  `${POINT}fn eq<T>(&Point.this, other : &Point) => true; ${PAIR}first == second`,
])("interpretTuff(%p) does not use that eq", (input) => {
  expect(interpretTuff(input)).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch, cause: expect.stringContaining("== is used with a struct Point") } });
});

test("a non-name operand is told to use a name", () => {
  const result = interpretTuff(`${POINT}${EQ}${PAIR}first == Point { x : 3, y : 4 }`);
  expect(result).toMatchObject({ ok: false, error: { fix: expect.stringContaining("bind each side to a name") } });
});

test("a replaced eq is told there is one fn per name", () => {
  const input = "struct A { v : I32 } struct B { v : I32 } fn eq(&A.this, other : &A) => true; fn eq(&B.this, other : &B) => true; let a = A { v : 1 }; a == a";
  expect(interpretTuff(input)).toMatchObject({ ok: false, error: { fix: expect.stringContaining("only one fn named eq") } });
});

test("a field is read through two references", () => {
  expect(interpretTuff(`${POINT}let p = Point { x : 3, y : 4 }; let r = &p; let rr = &r; (**rr).x`)).toEqual(ok(3));
});
