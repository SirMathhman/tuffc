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

const W = "struct W { f : I32 }";
const OWN = "struct W { f : I32 } fn eq(&W.this, other : &W) => W.this.f == other.f;";
const RUN = "run(W { f : 1 }, W { f : 1 })";

test.each<[string, number]>([
  [`${W} fn run(a : W, b : W) : I32 => match (a) { case b => 1; case _ => 2; }; ${RUN}`, 1],
  [`${OWN} fn run(a : W, b : W) : I32 => match (a) { case b => 1; case _ => 2; }; ${RUN}`, 1],
  [`${W} fn run(a : W, b : W) : I32 => { let n = match (a) { case b => 1; case _ => 2; }; n }; ${RUN}`, 1],
  [`struct W { f : I32 } fn same(&W.this, b : W) : I32 => { let a = W { f : 1 }; match (a) { case b => 1; case _ => 2; } }; let w = W { f : 1 }; w.same(W { f : 1 })`, 1],
])("a struct case inside a fn body: interpretTuff(%p) returns %p (reviewer-described)", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

const DROP = "fn drop(&D.this) => {}; struct D { n : I32 } struct P { x : I32 } let k = D { n : 1 }; fn eq(&P.this, other : &P) => { let t = k; true }; let a = P { x : 1 }; let b = P { x : 1 };";
const WRITE = "struct P { x : I32 } let mut n = 1; fn eq(&P.this, other : &P) => { n = 2; true }; let a = P { x : 1 }; let b = P { x : 1 }; let r = &n;";
const HELD = "struct P { x : &I32 } let mut n = 1; let p = P { x : &n }; let q = P { x : &n }; n = 2;";

test.each<[string, string]>([
  [`${DROP} let c = match (a) { case b => 1; case _ => 2; }; let d = match (a) { case b => 1; case _ => 2; }; c + d`, `${DROP} let c = a == b; let d = a == b; 1`],
  [`${WRITE} let c = match (a) { case b => 1; case _ => 2; }; *r`, `${WRITE} let c = a == b; *r`],
  [`${HELD} match (p) { case q => 1; case _ => 2; }`, `${HELD} p == q`],
  [`${DROP} let mut i = 0; while (i < 2) { let c = match (a) { case b => 1; case _ => 2; }; i += 1; } i`, `${DROP} let mut i = 0; while (i < 2) { let c = a == b; i += 1; } i`],
])("a case is borrow checked as == is: %p (reviewer-described)", (matched, compared) => {
  const error = (input: string) => interpretAndCompileTuff(input).match(() => "ok", (failed) => String(failed.reason));

  expect(error(compared)).not.toBe("ok");
  expect(error(matched)).toBe(error(compared));
});

test.each<[string, string]>([
  ["match (1) { case true => 1; case _ => 2; }", "a case is a boolean, but the value of match is a number"],
  ["let n = 5; match (5U8) { case n => 1; case _ => 2; }", "case n is a number, but the value of match is a u8"],
  ["match ([1, 2]) { case _ => 1; }", "match needs a number, boolean, char, text, array, or struct"],
])("interpretTuff(%p) says %p (reviewer-described)", (input, cause) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { cause: expect.stringContaining(cause) } });
});
