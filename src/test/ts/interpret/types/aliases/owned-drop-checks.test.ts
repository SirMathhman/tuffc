import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

const START = "struct B {} let mut x = 0; ";
const DA = "fn dropA(b : B) : Void => { x += 1; }; type A = B drop dropA; ";
const PLAIN = "fn drop(B.this) : Void => { x += 1; }; ";
const NEW_A = "let a : A = B {}; ";
const WRITTEN = "x is written";

// Each program reads r after a drop has written x.
test.each<[string]>([
  [`${START}let mut b = B {}; ${DA}let r = &x; ${NEW_A}b = a; *r`],
  [`${START}let mut v = B {}; ${DA}let r = &x; { ${NEW_A}v = a; } *r`],
  [`${START}struct W { a : B } fn take(w : W) => { let y = w.a; } ${DA}let r = &x; { ${NEW_A}take(W { a : a }); } *r`],
  [`${START}fn take(w : [B; 1]) => { let y = w[0]; } ${DA}let r = &x; { ${NEW_A}take([a]); } *r`],
  [`${START}let mut g = B {}; fn steal() => { let t = g; } ${DA}let r = &x; { ${NEW_A}g = a; steal(); } *r`],
  [`${START}fn P() => { out fn eat(b : B) : Void => { let y = b; }; this } ${DA}let r = &x; { let mut p = P(); ${NEW_A}p.eat(a); } *r`],
  [`${START}${PLAIN}let mut b = B {}; let r = &x; b = B {}; let v = *r; let k = b; v`],
  [`${START}fn take<T>(t : T) : Void => {}; ${PLAIN}let r = &x; { take(B {}); } *r`],
  [`${START}struct C {} type O = B | C; ${PLAIN}let r = &x; { let o : O = B {}; } *r`],
])("interpretTuff(%p) reports the write of x", (input) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.ReferenceMisuse } });
  if (!result.ok) expect(result.error.cause).toContain(WRITTEN);
});

const ARRAY = `${START}${DA}let held : [A; 1] = [B {}]; `;

test.each<[string]>([
  [`${ARRAY}let r = &held; let c = r[0]; let d = r[0]; 0`],
  [`${ARRAY}for (e in held) { let c = e; } 0`],
  [`${START}fn first(r : &[B; 1]) => { let c = r[0]; } ${DA}let held : [A; 1] = [B {}]; first(&held); 0`],
])("interpretTuff(%p) rejects a second owner", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MoveRejected } });
});

test.each<[string, number]>([
  // A method owns what it takes by value, so it drops it.
  [`${START}fn P() => { out fn eat(b : B) : Void => {}; this } ${DA}{ let mut p = P(); ${NEW_A}p.eat(a); } x`, 1],
  // A value copied out of a reference has no second owner when nothing drops it.
  [`${START}let held = [B {}]; let r = &held; let c = r[0]; let d = r[0]; x`, 0],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});
