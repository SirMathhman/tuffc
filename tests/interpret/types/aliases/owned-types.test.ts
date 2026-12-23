import { expect, test } from "bun:test";
import { interpretTuff } from "../../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../../src/diagnostics/result.ts";

const STRUCT = "struct B { x : I32 } let mut n = 0; ";
const DROP_B = "fn drop(B.this) : Void => { n += 1; }; ";
const OWNED_A = "owned type A = B; fn drop(A.this) : Void => { n += 100; }; ";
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
  [`${STRUCT}${DROP_B}owned type A = B; fn drop(A.this) : Void => { n += 100; let inner : B = A.this; }; { ${NEW_A} } n`, 101],
  [`${STRUCT}${OWNED_A}owned type C = B; fn drop(C.this) : Void => { n += 10; }; { ${NEW_A} let c : C = a; } n`, 100],
  [`${STRUCT}${OWNED_A}owned type D = A; fn drop(D.this) : Void => { n += 10; }; { let d : D = B { x : 1 }; } n`, 10],
  ["struct S<T> { v : T } let mut n = 0; owned type W<T> = S<T>; fn drop(W<I32>.this) : Void => { n += 1; }; { let w : W<I32> = S<I32> { v : 1 }; } n", 1],
  ["let mut n = 0; owned type Buf = [I32; 2]; fn drop(Buf.this) : Void => { n += Buf.this[0]; }; { let b : Buf = [7, 8]; let c : [I32; 2] = b; } n", 7],
  [`${BOTH}fn f(&B.this) : I32 => B.this.x; let a : A = B { x : 4 }; a.f() + a.x`, 8],
  [`${BOTH}${NEW_A} let b = B { x : 1 }; if (a == b) 1 else 0`, 1],
  ["let owned = 3; owned + 1", 4],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

const BORROWED = "struct B {} let mut x = 0; owned type A = B; fn drop(A.this) : Void => { x = 1; }; ";

test.each<[string, InterpretTuffReason, string]>([
  [`${BOTH}fn eq(&A.this, other : &A) => true; 0`, InterpretTuffReason.TypeMismatch, "owned type"],
  [`${BOTH}let a = A { x : 1 }; 0`, InterpretTuffReason.MalformedExpression, "is an owned type"],
  [`${STRUCT}owned type A = B; 0`, InterpretTuffReason.MalformedExpression, "not followed by its drop"],
  [`${STRUCT}owned type A = B; ${NEW_A} fn drop(A.this) : Void => {}; 0`, InterpretTuffReason.MalformedExpression, "not followed by its drop"],
  [`${STRUCT}owned type A = B; fn drop(&A.this) : Void => {}; 0`, InterpretTuffReason.MalformedExpression, "not followed by its drop"],
  ["owned type A = I32; 0", InterpretTuffReason.MalformedExpression, "not a struct that moves or an array"],
  ["copy struct C {} owned type A = C; 0", InterpretTuffReason.MalformedExpression, "not a struct that moves or an array"],
  [`${BORROWED}${TAKE}let r = &x; let a : A = B {}; take(a); *r`, InterpretTuffReason.ReferenceMisuse, "x is written"],
  [`${BORROWED}let r = &x; { let a : A = B {}; let b : B = a; } *r`, InterpretTuffReason.ReferenceMisuse, "x is written"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = interpretTuff(input);
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});
