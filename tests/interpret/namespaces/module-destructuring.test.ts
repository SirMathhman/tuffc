import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

const COUNTER = "module Counter { out let mut amount = 1I32; out fn increment(a : I32) : Void => { amount += a; } out fn get() => amount; } ";

test.each<[string, number]>([
  [`${COUNTER}let { amount } = Counter; amount`, 1],
  [`${COUNTER}let { amount } = Counter; Counter.increment(2); amount`, 1],
  [`${COUNTER}let { get } = Counter; get()`, 1],
  [`${COUNTER}let { increment } = Counter; increment(2); Counter.amount`, 3],
  [`${COUNTER}let { get } = Counter; get(); Counter.amount`, 1],
  [`${COUNTER}let &{ amount } = Counter; *amount + 1`, 2],
  [`${COUNTER}let &{ get } = Counter; get()`, 1],
  [`${COUNTER}let &mut { amount } = Counter; *amount = 5; Counter.amount`, 5],
  [`${COUNTER}let &mut { amount, increment } = Counter; increment(3); *amount`, 4],
  [`${COUNTER}let &mut { increment } = Counter; increment(2); Counter.amount`, 3],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test.each<[string, InterpretTuffReason, string]>([
  [`module M { out let a = [1, 2]; } let { a } = M; 1`, InterpretTuffReason.TypeMismatch, "is not copy"],
  [`${COUNTER}let { nope } = Counter; 1`, InterpretTuffReason.TypeMismatch, "has no field or method named \"nope\""],
  [`${COUNTER}let [a] = Counter; 1`, InterpretTuffReason.TypeMismatch, "is taken in brackets"],
  [`struct P { x : I32 } let p = P { x: 1 }; let &mut { x } = p; 1`, InterpretTuffReason.TypeMismatch, "takes the fields of a module"],
  [`${COUNTER}let &{ amount } = Counter; Counter.increment(1); *amount`, InterpretTuffReason.ReferenceMisuse, "is written while"],
  [`${COUNTER}let { get } = Counter; Counter.increment(2); get()`, InterpretTuffReason.ReferenceMisuse, "is written while get borrows it"],
])("interpretTuff(%p) fails with %p", (input, reason, cause) => {
  const result = interpretTuff(input);
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});
