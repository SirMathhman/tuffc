import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { outcomeOf } from "../../outcome.ts";

const POINT = "struct P { x : I32, y : I32 } let origin = P { x : 0, y : 0 };";
const EQ = "struct Q { x : I32, y : I32 } fn eq(&Q.this, other : &Q) => Q.this.x == other.x;";

test.each<[string, number]>([
  ['match ("b") { case "a" => 1; case "b" => 2; case _ => 3; }', 2],
  ['match ("zz") { case "a" => 1; case _ => 3; }', 3],
  ['let s = "ab"; match (s) { case "ab" => 1; case _ => 2; }', 1],
  ['let a = "x"; match ("x") { case a => 1; case _ => 2; }', 1],
  ["let limit = 5; match (5) { case limit => 1; case _ => 2; }", 1],
  ["let c = 'q'; match ('q') { case c => 1; case _ => 2; }", 1],
  ["let t = true; match (false) { case t => 1; case _ => 2; }", 2],
  [`${POINT} let p = P { x : 0, y : 0 }; match (p) { case origin => 1; case _ => 2; }`, 1],
  [`${POINT} let p = P { x : 0, y : 1 }; match (p) { case origin => 1; case _ => 2; }`, 2],
  [`${POINT} let p = P { x : 3, y : 4 }; match (p) { case origin => 1; case { x, y } => x; }`, 3],
  [`${EQ} let a = Q { x : 1, y : 2 }; let b = Q { x : 1, y : 9 }; match (a) { case b => 1; case _ => 2; }`, 1],
  ['fn f(s : &Str) => match (s) { case "hi" => 1; case _ => 2; }; f("hi") + f("no")', 3],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  ['match ("a") { case "a" => 1; }', InterpretTuffReason.MalformedExpression],
  ['match (1) { case "a" => 1; case _ => 2; }', InterpretTuffReason.TypeMismatch],
  ['match ("a") { case 1 => 1; case _ => 2; }', InterpretTuffReason.TypeMismatch],
  ["let a = true; match (1) { case a => 1; case _ => 2; }", InterpretTuffReason.TypeMismatch],
  [`${POINT} match (P { x : 0, y : 0 }) { case origin => 1; case _ => 2; }`, InterpretTuffReason.TypeMismatch],
  [`${POINT} let n = 1; match (origin) { case n => 1; case _ => 2; }`, InterpretTuffReason.TypeMismatch],
])("interpretTuff(%p) is an error with reason %p", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason } });
});
