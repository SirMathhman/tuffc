import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

// The reviewer's probes: each program made one value drop two or three times.
const START = "struct B {} let mut n = 0; ";
const CLOSE = "fn close(b : B) : Void => { n += 1; }; type A = B drop close; ";
const BASE = `${START}${CLOSE}`;
const PAIR = "struct W { a : B, b : B } ";
const W = `${START}${PAIR}${CLOSE}`;
const NEW_W = "let w = W { a : B {}, b : B {} }; ";
const A_W = `${START}struct W { a : A, b : A } `;
const OWNED = `${START}${CLOSE}struct W { a : A, b : A } let w = W { a : B {}, b : B {} }; `;
const DROP_W = "fn drop(W.this) : Void => {}; ";

test.each<[string]>([
  // 1. closure bodies
  [`${BASE}let a : A = B {}; let f = () => { let y = a; 0 }; f(); f(); n`],
  [`${BASE}let held : [A; 1] = [B {}]; let r = &held; let f = () => { let y = r[0]; 0 }; f(); n`],
  [`${START}${PAIR}${CLOSE}let f = (w : W) => { let y = w.a; 0 }; ${DROP_W}f(W { a : B {}, b : B {} }); n`],
  // 2. names bound over a value that stays put
  [`${OWNED}if (w is { a, b }) { let y = a; } n`],
  [`${OWNED}fn take(x : B) : Void => {}; if (w is { a, b }) { take(a); } n`],
  [`${OWNED}struct H { p : B } if (w is { a, b }) { let h = H { p : a }; } n`],
  // 3. a part taken from something that is not a plain name
  [`${OWNED}{ let y = (if (true) w else w).a; } n`],
  [`${OWNED}{ let r = &w; let y = (*r).a; } n`],
  [`${OWNED}{ let y = { let z = 0; w }.a; } n`],
  // 4. a drop that moves its own receiver on
  [`${W}fn drop(W.this) : Void => { let k = W.this; }; { ${NEW_W}} n`],
  [`${W}fn take(x : W) : Void => {}; fn drop(W.this) : Void => { take(W.this); }; { ${NEW_W}} n`],
  [`${W}fn drop(W.this) : Void => { let k = [W.this]; }; { ${NEW_W}} n`],
  // 5. method and generic bodies
  [`${START}fn P() => { out fn m(v : &[B; 1]) : Void => { let y = v[0]; }; this } ${CLOSE}{ let held : [A; 1] = [B {}]; let mut p = P(); p.m(&held); } n`],
  [`${BASE}fn dup<T>(v : &[T; 1]) : Void => { let y = v[0]; }; { let held : [A; 1] = [B {}]; dup(&held); } n`],
])("interpretTuff(%p) rejects a second owner", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MoveRejected } });
});

const WRITER = "struct B {} let mut x = 0; fn drop(B.this) : Void => { x += 1; }; struct H { p : B } ";

test.each<[string]>([
  // 7. a move on one path does not cancel the drop on the other
  [`${WRITER}let r = &x; { let a = B {}; if (x == 5) { let { p } = H { p : a }; } } *r`],
  [`${WRITER}let r = &x; { let mut a = B {}; if (x == 5) { let k = a; } a = B {}; } *r`],
])("interpretTuff(%p) reports the write of x", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.ReferenceMisuse } });
});

test.each<[string, InterpretTuffReason]>([
  // 6. a type with a drop is declared at the top level only
  [`${START}fn mk() => { fn close(b : B) : Void => {}; type A = B drop close; 0 }; 0`, InterpretTuffReason.MalformedExpression],
  // 9. drop names a declared fn
  [`${START}let close = (b : B) => 0; type A = B drop close; 0`, InterpretTuffReason.TypeMismatch],
])("interpretTuff(%p) is rejected", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason } });
});

// 8. a drop runs for a local of a method
test("interpretTuff runs the drop of a local in a method", () => {
  const source = "struct B { id : I32 } let mut n = 0; fn drop(B.this) : Void => { n = 1; }; fn P() => { out fn go() : Void => { let y = B { id : 1 }; }; this } { let mut p = P(); p.go(); } n";
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value: 1 });
});
