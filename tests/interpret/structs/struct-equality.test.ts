import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

const POINT = "struct Point { x : I32, y : I32 } ";
const EQ = "fn eq(&Point.this, other : &Point) => (*Point.this).x == (*other).x && (*Point.this).y == (*other).y; ";
const NEQ = "fn neq(&Point.this, other : &Point) => Point.this.x != other.x || Point.this.y != other.y; ";
const PAIR = "let first = Point { x : 3, y : 4 }; let second = Point { x : 3, y : 4 }; ";

test.each<[string, number]>([
  [`${POINT}${EQ}${PAIR}first == second`, 1],
  [`${POINT}${NEQ}${PAIR}first != second`, 0],
  [`${POINT}${EQ}${PAIR}let same = first == second; first.x + second.y`, 7],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason, string]>([
  [`${POINT}${PAIR}first == second`, InterpretTuffReason.TypeMismatch, "== is used with a struct Point"],
  [`${POINT}${EQ}${PAIR}first != second`, InterpretTuffReason.TypeMismatch, "!= is used with a struct Point"],
  [`${POINT}fn eq(Point.this, other : Point) => true; ${PAIR}first == second`, InterpretTuffReason.TypeMismatch, "== is used with a struct Point"],
  [`${POINT}fn eq(&Point.this, other : &Point) => Point.this.x; ${PAIR}first == second`, InterpretTuffReason.TypeMismatch, "where a boolean is required"],
  [`${POINT}${PAIR}(*first).x`, InterpretTuffReason.ReferenceMisuse, "is not a reference"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = interpretTuff(input);
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});
