import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../guards.ts";
import { outcomeOf } from "../../outcome.ts";

const ID = "fn id<T>(x: T) : T => x; ";

test.each<[string, number]>([
  [`${ID} id<U8>(7U8)`, 7],
  [`${ID} id<Bool>(true)`, 1],
  [`${ID} id<[U8; 2]>([1U8, 2U8])[1]`, 2],
  ["fn id<T>(x: T) : T => x; fn twice<T>(x: T) : T => id<T>(x); twice<U8>(5U8)", 5],
  ["fn pick<T>(a: T, b: T, c: Bool) : T => if (c) a else b; pick<U8>(1U8, 2U8, false)", 2],
  ["fn keep<T>(x: T) : T => { let y: T = x; y }; keep<U8>(9U8)", 9],
  ["struct Box<T> { v : T } fn wrap<T>(x: T) : Box<T> => Box<T> { v : x }; wrap<U8>(3U8).v", 3],
  ["fn lt<T>(x: T) : T => x; let Box = 3; lt<U8>(1U8); Box < 4", 1],
  [`${ID} id(1U8)`, 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  [`${ID} id<U8, Bool>(1U8)`, InterpretTuffReason.TypeMismatch, "takes 1 type argument, but the call gives 2"],
  ["fn bad<T>(x: T) : T => 1; bad<U8>(1U8)", InterpretTuffReason.TypeMismatch, "the return type is the type parameter T"],
  ["fn bad<T>(x: T) : T => x + 1U8; bad<U8>(1U8)", InterpretTuffReason.TypeMismatch, "+ is used with the type parameter T"],
  ["fn id<T, T>(x: T) : T => x; 1", InterpretTuffReason.MalformedExpression, "is declared twice"],
  ["fn outer<T>(x: T) : T => { fn inner(y: T) : T => y; inner(x) }; outer<U8>(2U8)", InterpretTuffReason.MalformedExpression, "names the type parameter T of an enclosing function"],
])("interpretTuff(%p) fails with %p whose cause mentions %p", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));

  expect(result).toMatchObject({ ok: false, error: { reason } });
  expect(result.ok ? "" : result.error.cause).toContain(cause);
});

test.each<[string, number]>([
  ["fn g<T>(x: T) : Bool => x is U8; g<U8>(1U8)", 1],
  ["fn g<T>(x: T) : Bool => x is U8; g<Bool>(true)", 0],
  ["fn g<T>(x: U8) : Bool => x is T; g<Bool>(1U8)", 0],
  ["fn f<T>(x: T) : U8 => 1U8; let x = 2U8; plusU8(f<U8>(x), x)", 3],
  ["fn f<T>(x: T) : T => x; let a = 1; let b = 2; a < b", 1],
  ["fn outer<T>(x: T) : T => { fn inner<U>(y: U) : U => y; inner<T>(x) }; outer<U8>(1U8)", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  ["fn f<T>(x: T) : T => x; f<Q>(1)", InterpretTuffReason.MalformedExpression, "where a type is required"],
  ["fn id<T>(x: T) : T => x; id<U8>(1U8, 2U8)", InterpretTuffReason.TypeMismatch, "takes 1 argument,"],
  ["fn g<T>(x: T) : U8 => if (x is U8) { x + 1U8 } else { 0U8 }; g<U8>(4U8)", InterpretTuffReason.TypeMismatch, "the type parameter T"],
  ["fn outer<T>(x: T) : T => { fn inner() : T => x; inner() }; outer<U8>(1U8)", InterpretTuffReason.MalformedExpression, "names the type parameter T of an enclosing function"],
  ["fn outer<T>(x: T) : T => { fn inner(y: T) : T => y; inner(x) }; outer<U8>(1U8)", InterpretTuffReason.MalformedExpression, "names the type parameter T of an enclosing function"],
  ["fn outer<T>(x: T) : U8 => { fn inner() : U8 => { let y: T = x; 1U8 }; inner() }; outer<U8>(1U8)", InterpretTuffReason.MalformedExpression, "names the type T"],
  ["fn g<T>(x: T) : U8 => { let mut a: [T; 2] = [x, x]; 1U8 }; g<U8>(1U8)", InterpretTuffReason.UseAfterMove, "was moved"],
])("interpretTuff(%p) fails with %p whose cause mentions %p", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));

  expect(result).toMatchObject({ ok: false, error: { reason } });
  expect(result.ok ? "" : result.error.cause).toContain(cause);
});

test("a generic fn that returns a copy array leaves the argument usable", () => {
  expect(outcomeOf(interpretAndCompileTuff("fn g<T>(x: T) : T => x; let a = [1U8, 2U8]; let b = g<[U8; 2]>(a); a[0]"))).toMatchObject({ ok: true, value: 1 });
});
