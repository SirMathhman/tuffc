import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

const BOX = "struct Box<T> { v : T } ";

test.each<[string, number]>([
  [`${BOX}type P<T> = Box<T>; let b: P<U8> = Box<U8> { v : 1U8 }; b.v`, 1],
  ["type Id<T> = T; let x: Id<Bool> = true; x is Bool", 1],
  ["type Pair<T> = [T; 2]; let p: Pair<U8> = [1U8, 2U8]; p[1]", 2],
  ["struct Pair2<A, B> { a : A, b : B } type Two<T, U> = Pair2<T, U>; let p: Two<U8, Bool> = Pair2<U8, Bool> { a : 1U8, b : true }; p.a", 1],
  ["type Id<T> = T; type Id2 = Id<U8>; let y: Id2 = 2U8; y", 2],
  ["type Id<T> = T; let x: Id<Id<Bool>> = true; x", 1],
  [`${BOX}type P<T> = Box<T>; let b: P<U8 | Bool> = Box<U8 | Bool> { v : true }; b.v is Bool`, 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason, string]>([
  [`${BOX}type P<T> = Box<T>; let b: P = Box<U8> { v : 1U8 }; 1`, InterpretTuffReason.MalformedExpression, "the type arguments of \"P\" are required"],
  ["type Pair<T> = [T; 2]; let p: Pair<U8, Bool> = [1U8, 2U8]; 1", InterpretTuffReason.MalformedExpression, "\"Pair\" takes 1 type argument, but 2 are given"],
  ["type Keep<T> = U8; 1", InterpretTuffReason.MalformedExpression, "the type parameter \"T\" of the alias \"Keep\" is not used"],
  ["type Two<T, U> = [T; 2]; 1", InterpretTuffReason.MalformedExpression, "the type parameter \"U\" of the alias \"Two\" is not used"],
  ["type Q<T> = T | Bool; 1", InterpretTuffReason.MalformedExpression, "a type parameter"],
  ["type Pair<T> = [T; 2]; fn f<T>(x: T) : Pair<T> => [x, x]; f<U8>(3U8)[1]", InterpretTuffReason.UseAfterMove, "was moved"],
  ["type Id<T> = T; type Id<T> = U8; 1", InterpretTuffReason.MalformedExpression, "is already declared as a type"],
])("interpretTuff(%p) fails with %p whose cause mentions %p", (input, reason, cause) => {
  const result = interpretTuff(input);

  expect(result).toMatchObject({ ok: false, error: { reason } });
  expect(result.ok ? "" : result.error.cause).toContain(cause);
});
