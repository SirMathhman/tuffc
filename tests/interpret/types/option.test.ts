import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

const OPTION = `struct Some<T> {
  field : T
}

struct None<T> {
}

type Option<T> = Some<T> | None<T>;

fn map<T, R>(Option<T>.this, mapper : (T) => R) : Option<R> => {
  match (Option<T>.this) {
    case Some<T> { field } => Some<R> { field : mapper(field) };
    case None<T> => None<R>;
  }
}

fn orElse<T>(Option<T>.this, other : T) : T => {
  match (Option<T>.this) {
    case Some<T> { field } => field;
    case None<T> => other;
  }
}

fn getSomeValue() : Option<I32> => Some<I32> {
  field : 1
};
`;

test.each<[string, number]>([
  [`${OPTION}\ngetSomeValue()\n  .map((param : I32) : I32 => param + 1)\n  .orElse(0)`, 2],
  [`${OPTION} fn getNone() : Option<I32> => None<I32>; getNone().map((p : I32) : I32 => p + 1).orElse(7)`, 7],
  [`${OPTION} let o = getSomeValue(); o.orElse(0)`, 1],
  [`${OPTION} orElse(getSomeValue(), 0)`, 1],
  // A case of a generic fn names its struct with the fn's type parameter, which the call replaces.
  ["struct W<T> { v : T } struct E<T> {} type O<T> = W<T> | E<T>; fn f<T>(o : O<T>, d : T) : T => match (o) { case W<T> { v } => v; case _ => d; }; f(W<I32> { v : 4 }, 0)", 4],
])("interpretTuff(%p) returns %p (Option)", (input, value) => {
  expect(interpretTuff(input)).toEqual(ok(value));
});

test.each<[string, InterpretTuffReason, string]>([
  // Nothing gives T, so it must be written.
  ["fn f<T>() : I32 => 1; f()", InterpretTuffReason.TypeMismatch, "takes 1 type argument"],
  ["let f = (p : I32) : Bool => p; 1", InterpretTuffReason.TypeMismatch, "result type"],
  // Cases that give different structs give their union, which is not one of them.
  ["struct A { x : I32 } struct B { x : I32 } fn f(b : Bool) : B => match (b) { case true => B { x : 1 }; case false => A { x : 2 }; }; 1", InterpretTuffReason.TypeMismatch, "union"],
])("interpretTuff(%p) fails with %p (inference and unions)", (input, reason, cause) => {
  expect(interpretTuff(input)).toMatchObject({ ok: false, error: { reason, cause: expect.stringContaining(cause) } });
});
