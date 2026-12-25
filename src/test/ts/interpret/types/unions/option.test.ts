import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../../guards.ts";
import { outcomeOf } from "../../../outcome.ts";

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
  [`${OPTION}\ngetSomeValue()\n  .map((param : I32) : I32 => plusI32(param, 1))\n  .orElse(0)`, 2],
  [`${OPTION} fn getNone() : Option<I32> => None<I32>; getNone().map((p : I32) : I32 => plusI32(p, 1)).orElse(7)`, 7],
  [`${OPTION} let o = getSomeValue(); o.orElse(0)`, 1],
  [`${OPTION} orElse(getSomeValue(), 0)`, 1],
  // A case of a generic fn names its struct with the fn's type parameter, which the call replaces.
  ["struct W<T> { v : T } struct E<T> {} type O<T> = W<T> | E<T>; fn f<T>(o : O<T>, d : T) : T => match (o) { case W<T> { v } => v; case _ => d; }; f(W<I32> { v : 4 }, 0)", 4],
  ["fn id<T>(a : T) : T => a; let mut x = 0; x = 5U8; let y = id(x); y", 5],
  ["fn id<T>(a : T) : T => a; let mut x = 0; x = 300I64; let y = id(x); if (y == 300I64) 1 else 0", 1],
  [`fn id<T>(a : T) : T => a; ${"id(".repeat(24)}1${")".repeat(24)}`, 1],
  [`${OPTION} fn pick(b : Bool) : Option<I32> => if (b) Some<I32> { field : 1 } else None<I32>; pick(true).orElse(0)`, 1],
  ["struct S<T> {} type O<T>=S<T>; 1", 1],
])("interpretTuff(%p) returns %p (Option)", (input, value) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: value });
});

test.each<[string, InterpretTuffReason, string]>([
  // Nothing gives T, so it must be written.
  ["fn f<T>() : I32 => 1; f()", InterpretTuffReason.TypeMismatch, "takes 1 type argument"],
  ["let f = (p : I32) : Bool => p; 1", InterpretTuffReason.TypeMismatch, "result type"],
  // Cases that give different structs give their union, which is not one of them.
  ["struct A { x : I32 } struct B { x : I32 } fn f(b : Bool) : B => match (b) { case true => B { x : 1 }; case false => A { x : 2 }; }; 1", InterpretTuffReason.TypeMismatch, "union"],
])("interpretTuff(%p) fails with %p (inference and unions)", (input, reason, cause) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason, cause: expect.stringContaining(cause) } });
});

test.each([
  "struct B { v : I32 } fn get(B.this) : I32 => 1; struct C { v : I32 } C { v : 1 }.get()",
  "struct B { v : I32 } fn get(B.this) : I32 => 1; 5.get()",
])("interpretTuff(%p) names no temporary", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { cause: expect.not.stringContaining(" receiver ") } });
});
