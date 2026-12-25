import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { guarded } from "../../../guards.ts";
import { outcomeOf } from "../../../outcome.ts";

const WRAPPER = "struct Wrapper { field : I32 } let mut amount = 0; fn drop(Wrapper.this) : Void => { amount = plusI32(amount, Wrapper.this.field); }; ";

test.each<[string, number]>([
  [WRAPPER + "let wrapper = Wrapper { field : 100 }; amount", 100],
  [WRAPPER + "let wrapper = Wrapper { field : 100 }; let other = wrapper; amount", 100],
  [WRAPPER + "let wrapper = Wrapper { field : 100 }; amount = 5; wrapper.field; amount", 105],
  [WRAPPER + "fn take(Wrapper.this) : I32 => Wrapper.this.field; let wrapper = Wrapper { field : 100 }; let v = wrapper.take(); amount", 100],
  [WRAPPER + "fn take(Wrapper.this) : I32 => Wrapper.this.field; let wrapper = Wrapper { field : 100 }; let v = take(wrapper); amount", 100],
  ["struct W { f : I32 } let mut n = 0; fn drop(W.this) : Void => { n = n + 1; }; let w = W { f : 1 }; let r = &w; let before = n; (*r).f; before", 0],
  ["struct W { f : I32 } let mut n = 0; fn drop(W.this) : Void => { n = n + 1; }; let w = W { f : 1 }; fn h() : I32 => w.f; let before = n; h(); before", 0],
  ["struct W { f : I32 } let mut n = 0; fn drop(W.this) : Void => { n = n + 1; }; let mut w = W { f : 1 }; let o = w; o.f; w = W { f : 2 }; w.f; n", 2],
  ["struct W { f : I32 } let mut n = 0; fn drop(W.this) : Void => { n = n + 1; }; let mut w = W { f : 1 }; w = W { f : 2 }; w.f; n", 2],
  ["struct W { f : I32 } let mut n = 0; fn drop(W.this) : Void => { n = n + 1; }; fn mk() => { out let w = W { f : 1 }; this }; let s = mk(); n", 1],
  ["struct W { f : I32 } let mut n = 0; fn drop(W.this) : Void => { n = n + 1; }; fn mk() => { let w = W { f : 1 }; this }; let s = mk(); n", 1],
  ["struct A { f : I32 } struct B { f : I32 } let mut n = 0; fn drop(A.this) : Void => { n = n + 1; }; fn drop(B.this) : Void => { n = n + 10; }; let a = A { f : 1 }; let b = B { f : 1 }; n", 11],
])("interpretTuff(%p) is ok with %p (drop of a struct value)", (input, value) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: value });
});

test.each<[string, InterpretTuffReason]>([
  ["struct W { f : I32 } let mut n = 0; fn drop(W.this, x : I32) : Void => { n = n + 1; }; n", InterpretTuffReason.TypeMismatch],
  ["struct W { f : I32 } let mut n = 0; fn drop(W.this) : I32 => { n = n + 1; 0 }; n", InterpretTuffReason.TypeMismatch],
  ["copy struct W { f : I32 } let mut n = 0; fn drop(W.this) : Void => { n = n + 1; }; let w = W { f : 1 }; let o = w; n", InterpretTuffReason.TypeMismatch],
  ["struct W { f : I32 } let mut a = [1]; fn drop(W.this) : Void => { a[0] = 9; }; let r = &a; let w = W { f : 1 }; r[0]", InterpretTuffReason.ReferenceMisuse],
  ["struct W { f : I32 } let mut n = 0; fn drop(W.this) : Void => { n = n + 1; }; let f : &() => I32 = () => { let v = W { f : 1 }; 0 }; f(); n", InterpretTuffReason.TypeMismatch],
])("interpretTuff(%p) is rejected with %p (an invalid drop)", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason } });
});
