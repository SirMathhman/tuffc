import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../../guards.ts";
import { outcomeOf } from "../../../outcome.ts";

// Each drop appends its digit to n, so n shows which drops ran and in what order.
const BASE = "struct B { id : I32 } let mut n = 0; fn drop(B.this) : Void => { n = plusI32(timesI32(n, 10I32), B.this.id); }; fn one() : B => B { id : 1 }; ";
const HOLDER = `${BASE}struct W { a : B, b : B } fn mk() : W => W { a : B { id : 1 }, b : B { id : 2 } }; `;
const TWO = "[B { id : 1 }, B { id : 2 }]";

test.each<[string, number]>([
  // The names of a pattern own their parts, and what no name takes is dropped at once.
  [`${HOLDER}{ let { a, b } = mk(); } n`, 21],
  [`${HOLDER}{ let { a } = mk(); n = plusI32(timesI32(n, 10I32), 9); a.id; } n`, 291],
  [`${HOLDER}{ let w = mk(); let { a } = w; } n`, 21],
  [`${HOLDER}{ let { a } = mk(); let z = a; } n`, 21],
  [`${HOLDER}let v = match (mk()) { case { a } => a.id; }; n`, 21],
  [`${HOLDER}let w = mk(); { let v = match (w) { case { a } => 0; }; } n`, 21],
  [`${HOLDER}{ let z = match (mk()) { case { a } => a; }; n = plusI32(timesI32(n, 10I32), 9); z.id; } n`, 291],
  // A value that nothing takes ends with its statement.
  [`${BASE}one(); n`, 1],
  [`${BASE}{ B { id : 1 }; } n`, 1],
  [`${BASE}let f = () => B { id : 1 }; f(); n`, 1],
  [`${BASE}{ let w = one(); if (false) one() else w; } n`, 1],
  // A temporary ends once it has been read, and a part that was taken from it stays.
  [`${BASE}let x = one().id; n`, 1],
  [`${BASE}let x = ${TWO}[0].id; n`, 21],
  [`${BASE}{ let x = ${TWO}[0]; n = plusI32(timesI32(n, 10I32), 9); x.id; } n`, 291],
  [`${HOLDER}{ let x = mk().a; n = plusI32(timesI32(n, 10I32), 9); x.id; } n`, 291],
  [`${BASE}for (e in ${TWO}) { n = plusI32(timesI32(n, 10I32), 9); } n`, 9921],
  [`${BASE}struct L { xs : [B; 2] } for (e in L { xs : ${TWO} }.xs) { n = plusI32(timesI32(n, 10I32), 9); } n`, 9921],
  // A receiver taken by value belongs to the method.
  [`${BASE}fn P() => { let h = B { id : 1 }; out fn end(this) => 1; this } let q = P(); q.end(); n`, 1],
  // A value without a drop is copied out of a fn each time.
  ["struct C { v : I32 } let g = C { v : 1 }; fn get() : C => g; plusI32(plusI32(get().v, get().v), g.v)", 3],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  // A fn that takes a value from outside can take it once.
  [`${BASE}let g = one(); fn get() : B => g; { let a = get(); let c = get(); } n`, InterpretTuffReason.UseAfterMove],
  [`${BASE}let g = one(); fn eat() : Void => { let t = g; }; eat(); eat(); n`, InterpretTuffReason.UseAfterMove],
  [`${BASE}let g = one(); fn get() : B => g; fn two() : B => get(); { let a = two(); let c = two(); } n`, InterpretTuffReason.UseAfterMove],
  [`${BASE}let g = one(); fn get() : B => g; let mut i = 0; while (i < 2) { let a = get(); i = i + 1; } n`, InterpretTuffReason.UseAfterMove],
  [`${HOLDER}let g = mk(); fn eat() : Void => { let { a } = g; }; eat(); eat(); n`, InterpretTuffReason.UseAfterMove],
  [`${BASE}let g = one(); fn get() : B => g; let f = get; n`, InterpretTuffReason.MoveRejected],
  [`${BASE}struct C {} let g = one(); fn drop(C.this) : Void => { let t = g; }; n`, InterpretTuffReason.MoveRejected],
  // A pattern moves the name it takes apart.
  [`${HOLDER}let w = mk(); let { a } = w; w.a.id`, InterpretTuffReason.UseAfterMove],
  [`${BASE}let w = one(); if (true) one() else w; w.id`, InterpretTuffReason.UseAfterMove],
  [`${BASE}fn P() => { let h = B { id : 1 }; out fn end(this) => 1; this } let q = P(); q.end(); q.end()`, InterpretTuffReason.UseAfterMove],
])("interpretTuff(%p) is rejected with %p", (input, reason) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result.ok ? undefined : result.error.reason).toBe(reason);
});
