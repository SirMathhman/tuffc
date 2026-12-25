import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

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
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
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
  const result = outcomeOf(interpretAndCompileTuff(input));

  expect(result).toMatchObject({ ok: false, error: { reason } });
  expect(result.ok ? "" : result.error.cause).toContain(cause);
});

test.each<[string, number]>([
  [`${BOX}type Q<U> = Box<U>; let x = Box<U8> { v : 1U8 }; x.v`, 1],
  ["type P<T> = [T; 2]; type Q<U> = P<U>; let a: Q<U8> = [1U8, 2U8]; a[0]", 1],
  ["type P<T> = &T; let x = 1U8; let r: P<U8> = &x; *r", 1],
  ["type P<T> = [T; 2]; let a: P<U8> = [1U8, 2U8]; a is P<I8>", 0],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  [`${BOX}type Q<U> = Box<U>; let x = Q<U8> { v : 1U8 }; x.v`, InterpretTuffReason.MalformedExpression, "is a type alias, and a struct literal needs the struct's own name"],
  [`${BOX}type Q<U> = Box<U>; let x = Q { v : 1U8 }; x.v`, InterpretTuffReason.MalformedExpression, "is a type alias, and a struct literal needs the struct's own name"],
  ["type P<T> = [T; 2]; P", InterpretTuffReason.UnknownIdentifier, "is a type alias"],
])("interpretTuff(%p) fails with %p whose cause mentions %p", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(input));

  expect(result).toMatchObject({ ok: false, error: { reason } });
  expect(result.ok ? "" : result.error.cause).toContain(cause);
});
