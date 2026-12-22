import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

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

fn orElse<T>(Option<T>.this, other : T) => {
  match (Option<T>.this) {
    case Some<T> { field } => field;
    case None<T> => other;
  }
}

fn getSomeValue() : Option<I32> => Some<I32> { field : 1 };
`;

const TWO = "fn ap(f : (I32, I32) => I32) : I32 => f(2I32, 3I32); ";
const ONE = "fn ap(f : (I32) => I32) : I32 => f(2I32); ";

test.each<[string, number]>([
  [`${OPTION} getSomeValue().map((param : I32) => param + 1).orElse(0)`, 2],
  [`${OPTION} getSomeValue().map((param) => param + 1).orElse(0)`, 2],
  [`${OPTION} getSomeValue().map(param => param + 1).orElse(0)`, 2],
  [`${OPTION} getSomeValue().map(_ + 1).orElse(0)`, 2],
  [`${TWO} ap((a, b) => a + b)`, 5],
  [`${TWO} ap(_ * 10I32 + _)`, 23],
  [`${ONE} fn twice(x : I32) : I32 => x * 2I32; ap(twice(_))`, 4],
  [`${ONE} ap(x => x)`, 2],
  ["let x = 1; (x) + 1", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason]>([
  ["let f = x => x; 1", InterpretTuffReason.TypeMismatch],
  [`${TWO} ap(x => x)`, InterpretTuffReason.TypeMismatch],
  [`${ONE} ap(x => true)`, InterpretTuffReason.TypeMismatch],
  [`${OPTION} getSomeValue().map(p => p && true).orElse(0)`, InterpretTuffReason.TypeMismatch],
])("interpretTuff(%p) is an error with reason %p", (input, reason) => {
  expect(interpretTuff(input)).toMatchObject({ ok: false, error: { reason } });
});
