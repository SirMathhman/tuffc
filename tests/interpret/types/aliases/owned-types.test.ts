import { expect, test } from "bun:test";
import { interpretTuff } from "../../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../../src/diagnostics/result.ts";

const B = "struct B { x : I32 } owned type A = B; let mut n = 0; ";
const DROP_B = "fn drop(B.this) : Void => { n += 1; }; ";
const DROP_A = "fn drop(A.this) : Void => { n += 100; }; ";
const TAKE = "fn take(b : B) : Void => {}; ";
const NEW_A = "let a : A = B { x : 1 };";

test.each<[string, number]>([
  [`${B}${DROP_B}${DROP_A}{ ${NEW_A} } n`, 100],
  [`${B}${DROP_A}${DROP_B}{ ${NEW_A} } n`, 100],
  [`${B}${DROP_B}${DROP_A}{ let b = B { x : 1 }; } n`, 1],
  [`${B}${DROP_B}{ ${NEW_A} } n`, 1],
  [`${B}${DROP_A}{ ${NEW_A} let b : B = a; } n`, 100],
  [`${B}${DROP_B}${DROP_A}{ let b = B { x : 1 }; let a : A = b; } n`, 100],
  [`${B}${TAKE}${DROP_B}${DROP_A}{ ${NEW_A} take(a); } n`, 100],
  [`${B}${DROP_B}${DROP_A}fn take(a : A) : Void => {}; { take(B { x : 1 }); } n`, 100],
  [`${B}${DROP_B}${DROP_A}fn make() : A => B { x : 1 }; { let v = make(); } n`, 100],
  [`${B}${DROP_B}${DROP_A}{ let mut a : A = B { x : 1 }; a = B { x : 2 }; } n`, 200],
  [`${B}${DROP_B}${DROP_A}{ let mut b = B { x : 1 }; ${NEW_A} b = a; } n`, 101],
  [`${B}${DROP_B}fn drop(A.this) : Void => { n += 100; let inner : B = A.this; }; { ${NEW_A} } n`, 101],
  [`${B}owned type C = B; fn drop(C.this) : Void => { n += 10; }; ${DROP_A}{ ${NEW_A} let c : C = a; } n`, 100],
  [`${B}${DROP_A}owned type D = A; { let d : D = B { x : 1 }; } n`, 100],
  ["struct S<T> { v : T } owned type W<T> = S<T>; let mut n = 0; fn drop(W<I32>.this) : Void => { n += 1; }; { let w : W<I32> = S<I32> { v : 1 }; } n", 1],
  ["owned type Buf = [I32; 2]; let mut n = 0; fn drop(Buf.this) : Void => { n += Buf.this[0]; }; { let b : Buf = [7, 8]; let c : [I32; 2] = b; } n", 7],
  [`${B}fn f(&B.this) : I32 => B.this.x; let a : A = B { x : 4 }; a.f() + a.x`, 8],
  [`${B}${NEW_A} let b = B { x : 1 }; if (a == b) 1 else 0`, 1],
  ["let owned = 3; owned + 1", 4],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

const BORROWED = "struct B {} owned type A = B; let mut x = 0; fn drop(A.this) : Void => { x = 1; }; ";

test.each<[string, InterpretTuffReason, string]>([
  [`${B}fn eq(&A.this, other : &A) => true; 0`, InterpretTuffReason.TypeMismatch, "owned type"],
  [`${B}let a = A { x : 1 }; 0`, InterpretTuffReason.MalformedExpression, "is an owned type"],
  ["owned type A = I32; 0", InterpretTuffReason.MalformedExpression, "not a struct or an array"],
  ["struct B {} copy struct C {} owned type A = C; fn drop(A.this) : Void => {}; 0", InterpretTuffReason.TypeMismatch, "copy"],
  [`${BORROWED}${TAKE}let r = &x; let a : A = B {}; take(a); *r`, InterpretTuffReason.ReferenceMisuse, "x is written"],
  [`${BORROWED}let r = &x; { let a : A = B {}; let b : B = a; } *r`, InterpretTuffReason.ReferenceMisuse, "x is written"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = interpretTuff(input);
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});
