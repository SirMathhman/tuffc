import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../../guards.ts";
import { outcomeOf } from "../../../outcome.ts";

// Each drop appends its digit to n, so n shows which drops ran and in what order.
const BASE = "struct B { id : I32 } let mut n = 0; fn drop(B.this) : Void => { n = plusI32(timesI32(n, 10I32), B.this.id); }; ";
const HOLDER = `${BASE}struct W { a : B, b : B } `;
const OWN = `${HOLDER}fn drop(W.this) : Void => { n = plusI32(timesI32(n, 10I32), 9); }; `;
const PAIR = "W { a : B { id : 1 }, b : B { id : 2 } }";

test.each<[string, number]>([
  [`${HOLDER}{ let w = ${PAIR}; } n`, 21],
  [`${OWN}{ let w = ${PAIR}; } n`, 921],
  [`${BASE}{ let v = [B { id : 1 }, B { id : 2 }]; } n`, 21],
  [`${HOLDER}struct V { w : W } { let v = V { w : ${PAIR} }; } n`, 21],
  // A part that was moved out is dropped once, by its new owner.
  [`${HOLDER}{ let w = ${PAIR}; let y = w.a; } n`, 12],
  [`${BASE}{ let v = [B { id : 1 }, B { id : 2 }]; let y = v[0]; } n`, 12],
  [`${BASE}{ let v = [B { id : 1 }, B { id : 2 }]; let y = v[0]; } n`, 12],
  // Assigning over a part drops the value it held.
  [`${BASE}struct M { mut a : B, mut b : B } { let mut w : M = ${PAIR.replace("W", "M")}; w.a = B { id : 3 }; } n`, 123],
  [`${BASE}{ let mut v = [B { id : 1 }]; v[0] = B { id : 2 }; } n`, 12],
  [`${BASE}struct M { mut a : B, mut b : B } { let mut w : M = ${PAIR.replace("W", "M")}; let y = w.a; w.a = B { id : 3 }; } n`, 123],
  // A parameter drops what its value holds.
  [`${HOLDER}fn take(w : W) : Void => {}; { take(${PAIR}); } n`, 21],
  // A fn named after drop ends the value, then what it holds is dropped, once.
  [`${HOLDER}fn close(w : W) : Void => { n = plusI32(timesI32(n, 10I32), 8); }; type A = W drop close; { let w : A = ${PAIR}; } n`, 821],
  [`${HOLDER}fn close(w : W) : Void => { n = plusI32(timesI32(n, 10I32), 8); }; type A = W drop close; { close(${PAIR}); } n`, 821],
  [`${HOLDER}fn close(w : W) : Void => { n = plusI32(timesI32(n, 10I32), 8); let inner = w; }; type A = W drop close; { let w : A = ${PAIR}; } n`, 821],
  [`${BASE}fn close(v : [B; 1]) : Void => { n = plusI32(timesI32(n, 10I32), 8); }; type A = [B; 1] drop close; { let v : A = [B { id : 1 }]; } n`, 81],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  // A part cannot leave a value that has its own drop, which would later miss it.
  [`${OWN}let w = ${PAIR}; let y = w.a; 0`, InterpretTuffReason.MoveRejected],
  [`${HOLDER}fn drop(W.this) : Void => { let y = W.this.a; }; 0`, InterpretTuffReason.MoveRejected],
  [`${HOLDER}fn take(w : W) => { let y = w.a; } fn drop(W.this) : Void => {}; take(${PAIR}); 0`, InterpretTuffReason.MoveRejected],
  [`${OWN}let { a, b } = ${PAIR}; 0`, InterpretTuffReason.MoveRejected],
  // A second holder of a value that holds a drop would drop it again.
  [`${HOLDER}let v = [${PAIR}]; let r = &v; let c = r[0]; 0`, InterpretTuffReason.MoveRejected],
  // What a field's drop does is checked where the struct that holds it ends.
  [`struct B {} let mut x = 0; fn drop(B.this) : Void => { x = 1; }; struct W { a : B } let r = &x; { let w = W { a : B {} }; } *r`, InterpretTuffReason.ReferenceMisuse],
  [`struct B {} let mut x = 0; fn drop(B.this) : Void => { x = 1; }; let mut v = [B {}]; let r = &x; v[0] = B {}; let y = *r; let k = v; y`, InterpretTuffReason.ReferenceMisuse],
])("interpretTuff(%p) fails", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason } });
});
