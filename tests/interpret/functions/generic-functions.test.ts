import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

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
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason, string]>([
  [`${ID} id<U8, Bool>(1U8)`, InterpretTuffReason.TypeMismatch, "takes 1 type argument, but the call gives 2"],
  [`${ID} id(1U8)`, InterpretTuffReason.TypeMismatch, "takes 1 type argument, but the call gives 0"],
  ["fn bad<T>(x: T) : T => 1; bad<U8>(1U8)", InterpretTuffReason.TypeMismatch, "the return type is the type parameter T"],
  ["fn bad<T>(x: T) : T => x + 1U8; bad<U8>(1U8)", InterpretTuffReason.TypeMismatch, "+ is used with the type parameter T"],
  ["fn id<T, T>(x: T) : T => x; 1", InterpretTuffReason.MalformedExpression, "is declared twice"],
  ["fn outer<T>(x: T) : T => { fn inner(y: T) : T => y; inner(x) }; outer<U8>(2U8)", InterpretTuffReason.MalformedExpression, "names the type T"],
])("interpretTuff(%p) fails with %p whose cause mentions %p", (input, reason, cause) => {
  const result = interpretTuff(input);

  expect(result).toMatchObject({ ok: false, error: { reason } });
  expect(result.ok ? "" : result.error.cause).toContain(cause);
});
