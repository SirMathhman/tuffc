import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

// The programs of an architecture review. Each drop adds to n, so n counts the drops.
const P = "struct B {} let mut n = 0; fn close(b : B) : Void => { n += 1; }; ";
const T = "type A = B drop close; ";
const DROP = "fn drop(B.this) : Void => { n += 1; }; ";
const ONE = "fn one() : B => B {}; ";
const METHODS = "fn P() => { out fn end(this) => 1; this } fn drop(P.this) : Void => { n += 1; }; ";

test.each<[string, InterpretTuffReason]>([
  // A move of an outer name is remembered, also when the drop is declared after the fn that moves it.
  [`${P}${ONE}let mut g = one(); fn get() : B => g; fn two() : B => get(); ${T}{ let a : A = one(); g = a; let x = two(); let y = two(); } n`, InterpretTuffReason.UseAfterMove],
  [`${P}${ONE}let mut g = one(); fn get() : B => g; let f = get; ${T}{ let a : A = one(); g = a; let x = f(); let y = f(); } n`, InterpretTuffReason.MoveRejected],
  [`${P}${DROP}${ONE}let g = one(); fn eat() : Void => { let t = g; }; let f = () => { eat(); 0 }; f(); f(); n`, InterpretTuffReason.MoveRejected],
  [`${P}${DROP}${ONE}let g = one(); fn get() : B => g; let f = () => { let t = get(); 0 }; f(); f(); n`, InterpretTuffReason.MoveRejected],
  // A method that gives back a field gives it a second owner.
  [`${P}${ONE}fn P(a : B) => { out fn get() : B => a; this }; ${T}{ let x : A = one(); let p = P(x); let y = p.get(); let z = p.get(); } n`, InterpretTuffReason.MoveRejected],
  // A receiver taken by value from behind a reference stays there too.
  [`let mut n = 0; fn P() => { out fn back(this) => P.this; this } fn drop(P.this) : Void => { n += 1; }; { let q = P(); let r = &q; let s = r.back(); } n`, InterpretTuffReason.MoveRejected],
  // A method value takes its receiver as a call by name does.
  [`let mut n = 0; ${METHODS}let q = P(); P::end(q); q.end()`, InterpretTuffReason.UseAfterMove],
])("interpretTuff(%p) is rejected with %p", (input, reason) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result.ok ? undefined : result.error.reason).toBe(reason);
});

const PAIR = "struct B {} struct S { a : B, b : B } struct C {} let mut n = 0; fn drop(B.this) : Void => { n += 1; }; fn one() : B => B {}; fn mk() : S => S { a : B {}, b : B {} }; ";

test.each<[string, number]>([
  // A by-value method value drops what it takes.
  [`let mut n = 0; ${METHODS}{ let q = P(); P::end(q); } n`, 1],
  [`let mut n = 0; ${METHODS}{ let q = P(); let f = P::end; f(q); } n`, 1],
  // A return out of a match case ends every name of the case.
  [`${PAIR}fn f() : I32 => { let v = match (mk()) { case { a } => { return 1I32; 0I32 }; }; 0I32 } f(); n`, 2],
  // What was built before a return abandons an expression is dropped.
  [`${PAIR}fn f() : I32 => { let v = [one(), { return 1I32; one() }]; 0I32 } f(); n`, 1],
  [`${PAIR}fn f() : I32 => { let v = S { a : one(), b : { return 1I32; one() } }; 0I32 } f(); n`, 1],
  [`${PAIR}fn Q() => { out fn g(a : B, b : B) => 1; this } fn f() : I32 => { let q = Q(); let v = q.g(one(), { return 1I32; one() }); 0I32 } f(); n`, 1],
  // A yield leaves only its block, so the array is built and then dropped whole.
  [`${PAIR}{ let v = [one(), { yield one(); one() }]; } n`, 2],
  // A temporary ends once it has been tested.
  [`${PAIR}let t = one() is B; n`, 1],
  [`${PAIR}fn either() : S | C => mk(); let t = either() is S; n`, 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});
