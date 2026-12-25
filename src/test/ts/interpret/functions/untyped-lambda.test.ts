import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../guards.ts";
import { outcomeOf } from "../../outcome.ts";

const OPTION = `
struct Some<T> { field : T }
struct None<T> {}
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

fn getSomeValue() : Option<I32> => Some<I32> { field : 1 };
`;

const TWO = "fn ap(f : (I32, I32) => I32) : I32 => f(2I32, 3I32); ";
const ONE = "fn ap(f : (I32) => I32) : I32 => f(2I32); ";
const H = "fn ap(f : (I32) => I32, x : I32) : I32 => f(x); fn id(a : I32) : I32 => a; ";

test.each<[string, number]>([
  [`${OPTION} getSomeValue().map((param : I32) => plusI32(param, 1)).orElse(0)`, 2],
  [`${OPTION} getSomeValue().map((param) => plusI32(param, 1)).orElse(0)`, 2],
  [`${OPTION} getSomeValue().map(param => plusI32(param, 1)).orElse(0)`, 2],
  [`${OPTION} getSomeValue().map(plusI32(_, 1)).orElse(0)`, 2],
  [`${TWO} ap((a, b) => plusI32(a, b))`, 5],
  [`${TWO} ap((a, b) => minusI32(timesI32(a, 10I32), minusI32(0I32, b)))`, 23],
  [`${ONE} fn twice(x : I32) : I32 => timesI32(x, 2I32); ap(twice(_))`, 4],
  [`${ONE} ap(x => x)`, 2],
  ["let x = 1; (x) + 1", 2],
  [`${H}id(match (1I32) { case 1 => 2I32; case _ => 3I32; })`, 2],
  ["struct S { _ : I32 } fn id(a : I32) : I32 => a; let s = S { _ : 1 }; id(s._)", 1],
  [`${H}let _1 = 10I32; ap(plusI32(_, _1), 1I32)`, 11],
  [`${H}id(ap(plusI32(_, 1I32), 2I32))`, 3],
  [`${H}ap(x => ap(plusI32(_, 1I32), x), 2I32)`, 3],
  ["fn ap<T>(x : T, f : (T) => T) : T => f(x); fn g<U>(u : U) : U => ap(u, v => v); plusU8(g(1U8), g(2U8))", 3],
  ["fn ap2<A, B>(g : (B) => I32, f : (A) => B, a : A) : I32 => g(f(a)); ap2(y => plusI32(y, 1I32), x => plusI32(x, 1I32), 1I32)", 3],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  ["let f = x => x; 1", InterpretTuffReason.TypeMismatch],
  [`${TWO} ap(x => x)`, InterpretTuffReason.TypeMismatch],
  [`${ONE} ap(x => true)`, InterpretTuffReason.TypeMismatch],
  [`${OPTION} getSomeValue().map(p => p && true).orElse(0)`, InterpretTuffReason.TypeMismatch],
])("interpretTuff(%p) is an error with reason %p", (input, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason } });
});

test.each<[string, InterpretTuffReason, string]>([
  ["let _ = 5I32; 1", InterpretTuffReason.MalformedExpression, "_"],
  [
    "let mut c = 0; struct W { f : I32 } fn drop(W.this) => { c = c + 1; }; fn g(w : W, n : I32) => n; let q = &c; let w = W { f : 1 }; g(w, 1I32); *q",
    InterpretTuffReason.ReferenceMisuse,
    "c",
  ],
])("interpretTuff(%p) is an error with reason %p naming %p", (input, reason, name) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toMatchObject({ ok: false, error: { reason, cause: expect.stringContaining(name) } });
});

test("a message writes a placeholder as \"_\"", () => {
  expect(outcomeOf(interpretAndCompileTuff("let f = (x : I32) => x; f(_ + 1I32)"))).toMatchObject({ ok: false, error: { cause: expect.not.stringContaining("_1") } });
});

test("a \"_\" outside a call argument is an error", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x = _ + 1; 1"))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression, cause: expect.stringContaining("outside a call argument") } });
});
