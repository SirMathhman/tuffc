import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

const BOX = "struct Box<T> { v : T } ";

test.each<[string, number]>([
  [`${BOX}let b = Box<U8> { v : 1U8 }; b.v`, 1],
  [`${BOX}let b = Box<Bool> { v : true }; b.v`, 1],
  ["struct Pair<A, B> { a : A, b : B } let p = Pair<U8, Bool> { a : 2U8, b : true }; p.a", 2],
  [`${BOX}let b = Box<[U8; 2]> { v : [1U8, 2U8] }; b.v[1]`, 2],
  [`${BOX}let b = Box<Box<U8>> { v : Box<U8> { v : 3U8 } }; b.v.v`, 3],
  [`${BOX}struct Two<T> { b : Box<T> } let t = Two<U8> { b : Box<U8> { v : 4U8 } }; t.b.v`, 4],
  [`${BOX}let b: Box<U8 | Bool> = Box<U8 | Bool> { v : true }; b.v is Bool`, 1],
  [`${BOX}type B = Box<U8>; let b: B = Box<U8> { v : 1U8 }; b.v`, 1],
  [`${BOX}let b: Box<U8> = Box<U8> { v : 1U8 }; b.v`, 1],
  [`${BOX}let Box = 3; Box < 4`, 1],
  [`${BOX}let Box = 5; Box < 4`, 0],
  [`${BOX}let b = Box<U8> { v : 1U8 }; b.v`, 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  [`${BOX}let b = Box { v : 1U8 }; 1`, InterpretTuffReason.MalformedExpression, "takes type arguments, but the literal gives none"],
  [`${BOX}let b: Box = Box<U8> { v : 1U8 }; 1`, InterpretTuffReason.MalformedExpression, "the type arguments of \"Box\" are required"],
  [`${BOX}let b: Box<U8, Bool> = Box<U8> { v : 1U8 }; 1`, InterpretTuffReason.MalformedExpression, "takes 1 type argument, but 2 are given"],
  [`${BOX}let b: Box<U8> = Box<Bool> { v : true }; 1`, InterpretTuffReason.TypeMismatch, "but the annotation says a struct Box<U8>"],
  [`${BOX}let b = Box<U8> { v : true }; 1`, InterpretTuffReason.TypeMismatch, "the field \"v\" holds a u8"],
  ["struct Box<T> { v : T | Bool } 1", InterpretTuffReason.MalformedExpression, "has a member that is a type parameter"],
  ["struct P<T, T> { v : T } 1", InterpretTuffReason.MalformedExpression, "is declared twice"],
  ["struct Box<T> { v : U } 1", InterpretTuffReason.MalformedExpression, "where a type is required"],
  [`${BOX}let b: Box<U8, U8> = Box<U8> { v : 1U8 }; 1`, InterpretTuffReason.MalformedExpression, "takes 1 type argument,"],
  ["struct P<A, B> { a : A, b : B } let p: P<U8> = P<U8, Bool> { a : 1U8, b : true }; 1", InterpretTuffReason.MalformedExpression, "takes 2 type arguments"],
])("interpretTuff(%p) fails with %p whose cause mentions %p", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(input));

  expect(result).toMatchObject({ ok: false, error: { reason } });
  expect(result.ok ? "" : result.error.cause).toContain(cause);
});
