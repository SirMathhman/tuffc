import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../../guards.ts";
import { outcomeOf } from "../../../outcome.ts";

const STRUCT = "struct B { x : I32 } let mut n = 0; ";
const DROP_B = "fn drop(B.this) : Void => { n = plusI32(n, 1); }; ";
const OWNED_A = "fn dropA(b : B) : Void => { n = plusI32(n, 100); }; type A = B drop dropA; ";
const BOTH = `${STRUCT}${DROP_B}${OWNED_A}`;
const TAKE = "fn take(b : B) : Void => {}; ";
const NEW_A = "let a : A = B { x : 1 };";

test.each<[string, number]>([
  [`${BOTH}{ ${NEW_A} } n`, 100],
  [`${STRUCT}${OWNED_A}${DROP_B}{ ${NEW_A} } n`, 100],
  [`${BOTH}{ let b = B { x : 1 }; } n`, 1],
  [`${STRUCT}${OWNED_A}{ ${NEW_A} let b : B = a; } n`, 100],
  [`${BOTH}{ let b = B { x : 1 }; let a : A = b; } n`, 100],
  [`${STRUCT}${TAKE}${DROP_B}${OWNED_A}{ ${NEW_A} take(a); } n`, 100],
  [`${BOTH}fn take(a : A) : Void => {}; { take(B { x : 1 }); } n`, 100],
  [`${BOTH}fn make() : A => B { x : 1 }; { let v = make(); } n`, 100],
  [`${BOTH}{ let mut a : A = B { x : 1 }; a = B { x : 2 }; } n`, 200],
  [`${BOTH}{ let mut b = B { x : 1 }; ${NEW_A} b = a; } n`, 101],
  // The function named after drop ends the value, so the drop of its base does not run after it.
  [`${BOTH}{ dropA(B { x : 1 }); } n`, 100],
  // Called by hand, it ends the value once.
  [`${BOTH}{ ${NEW_A} dropA(a); } n`, 100],
  [`${STRUCT}${DROP_B}fn dropA(b : B) : Void => { n = plusI32(n, 100); let inner : B = b; }; type A = B drop dropA; { ${NEW_A} } n`, 101],
  [`${STRUCT}${OWNED_A}fn dropC(b : B) : Void => { n = plusI32(n, 10); }; type C = B drop dropC; { ${NEW_A} let c : C = a; } n`, 100],
  [`${STRUCT}${OWNED_A}fn dropD(a : A) : Void => { n = plusI32(n, 10); }; type D = A drop dropD; { let d : D = B { x : 1 }; } n`, 10],
  ["struct S<T> { v : T } let mut n = 0; fn dropW<T>(s : S<T>) : Void => { n += 1; }; type W<T> = S<T> drop dropW; { let w : W<I32> = S<I32> { v : 1 }; let u : W<U8> = S<U8> { v : 1 }; } n", 2],
  ["let mut n = 0; fn dropBuf(b : [I32; 2]) : Void => { n = plusI32(n, b[0]); }; type Buf = [I32; 2] drop dropBuf; { let b : Buf = [7, 8]; let c : [I32; 2] = b; } n", 7],
  [`${BOTH}fn f(&B.this) : I32 => B.this.x; let a : A = B { x : 4 }; plusI32(a.f(), a.x)`, 8],
  [`${BOTH}${NEW_A} let b = B { x : 1 }; if (a == b) 1 else 0`, 1],
  // The drop of an owned type runs where the value ends, in a method or a fn declared before the type.
  [`${STRUCT}struct H { y : I32 } fn hold() => { let h = H { y : 1 }; h.y }; fn dropH(h : H) : Void => { n = plusI32(n, 5); }; type G = H drop dropH; { let g : G = H { y : 1 }; } plusI32(n, hold())`, 6],
  // What the fn named after drop gives is ignored, as a C function that returns a status needs.
  [`${STRUCT}fn close(b : B) : I32 => { n += 1; 0 }; type A = B drop close; { let a : A = B { x : 1 }; } n`, 1],
  // drop is a name outside a type declaration.
  ["let drop = 3; drop + 1", 4],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

const BORROWED = "struct B {} let mut x = 0; fn dropA(b : B) : Void => { x = 1; }; type A = B drop dropA; ";

test.each<[string, InterpretTuffReason, string]>([
  [`${BOTH}fn eq(&A.this, other : &A) => true; 0`, InterpretTuffReason.TypeMismatch, "owned type"],
  [`${BOTH}fn drop(A.this) : Void => {}; 0`, InterpretTuffReason.TypeMismatch, "declares a drop for the owned type"],
  [`${BOTH}{ let b = B { x : 1 }; drop(b); } n`, InterpretTuffReason.TypeMismatch, "called by name"],
  [`${BOTH}let a = A { x : 1 }; 0`, InterpretTuffReason.MalformedExpression, "is an owned type"],
  [`${STRUCT}type A = B drop; 0`, InterpretTuffReason.MalformedExpression, "after \"drop\""],
  [`${STRUCT}type A = B drop missing; 0`, InterpretTuffReason.UnknownIdentifier, ""],
  [`${STRUCT}fn f(n : I32) : Void => {}; type A = B drop f; 0`, InterpretTuffReason.TypeMismatch, ""],
  [`${STRUCT}namespace N { fn f(b : B) : Void => {}; type A = B drop f; } 0`, InterpretTuffReason.MalformedExpression, "namespace"],
  ["fn f(n : I32) : Void => {}; type A = I32 drop f; 0", InterpretTuffReason.MalformedExpression, "not a struct that moves or an array"],
  ["copy struct C {} fn f(c : C) : Void => {}; type A = C drop f; 0", InterpretTuffReason.MalformedExpression, "not a struct that moves or an array"],
  [`${BORROWED}${TAKE}let r = &x; let a : A = B {}; take(a); *r`, InterpretTuffReason.ReferenceMisuse, "x is written"],
  [`${BORROWED}let r = &x; { let a : A = B {}; let b : B = a; } *r`, InterpretTuffReason.ReferenceMisuse, "x is written"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});
