import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../guards.ts";
import { outcomeOf } from "../../outcome.ts";

const COUNTER = "module Counter { out fn plusI32(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } if (b <= 0I32 && a >= I32::MIN - b) { return a + b; } 0I32 } out let mut amount = 1I32; out fn increment(a : I32) : Void => { amount = plusI32(amount, a); } out fn get() => amount; } ";
const NESTED = "namespace N { out module M { out let mut x = 1I32; this } } ";
const BUMP = "module B { out fn plusI32(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } if (b <= 0I32 && a >= I32::MIN - b) { return a + b; } 0I32 } out let mut n = 0I32; out fn bump(by : I32) : I32 => { n = plusI32(n, by); n } out fn read() => n; this } ";

test.each<[string, number]>([
  [`${COUNTER}let { amount } = Counter; amount`, 1],
  [`${COUNTER}let { amount } = Counter; Counter.increment(2); amount`, 1],
  [`${COUNTER}let { get } = Counter; get()`, 1],
  [`${COUNTER}let { increment } = Counter; increment(2); Counter.amount`, 3],
  [`${COUNTER}let { get } = Counter; get(); Counter.amount`, 1],
  [`${COUNTER}let &{ amount } = Counter; plusI32(*amount, 1)`, 2],
  [`${COUNTER}let &{ get } = Counter; get()`, 1],
  [`${COUNTER}let &mut { amount } = Counter; *amount = 5; Counter.amount`, 5],
  [`${COUNTER}let &mut { amount, increment } = Counter; increment(3); *amount`, 4],
  [`${COUNTER}let &mut { increment } = Counter; increment(2); Counter.amount`, 3],
  // A path reaches an out module in a pattern as a name does.
  [`${NESTED}let { x } = N::M; x`, 1],
  [`${NESTED}let &mut { x } = N::M; *x = 4I32; N::M.x`, 4],
  // Method values of one module run side by side.
  [`${BUMP}let { bump, read } = B; bump(1I32); read()`, 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason, string]>([
  [`${COUNTER}let { nope } = Counter; 1`, InterpretTuffReason.TypeMismatch, "has no field or method named \"nope\""],
  [`${COUNTER}let [a] = Counter; 1`, InterpretTuffReason.TypeMismatch, "is taken in brackets"],
  [`struct P { x : I32 } let p = P { x: 1 }; let &mut { x } = p; 1`, InterpretTuffReason.TypeMismatch, "takes the fields of a module"],
  [`${COUNTER}let &{ amount } = Counter; Counter.increment(1); *amount`, InterpretTuffReason.ReferenceMisuse, "is written while"],
  [`${COUNTER}let { get } = Counter; Counter.increment(2); get()`, InterpretTuffReason.ReferenceMisuse, "is written while get borrows it"],
  // A method value that changes its module writes it when it is called or passed on, as a call by name does.
  [`${COUNTER}let &{ amount } = Counter; let { increment } = Counter; increment(5I32); *amount`, InterpretTuffReason.ReferenceMisuse, "is written while amount borrows it"],
  [`${BUMP}let { bump } = B; let &{ n } = B; bump(1I32); *n`, InterpretTuffReason.ReferenceMisuse, "is written while n borrows it"],
  [`${BUMP}let { bump } = B; let &{ n } = B; fn call(f : &mut (I32) => I32) : I32 => f(1I32); call(bump); *n`, InterpretTuffReason.ReferenceMisuse, "is written while n borrows it"],
  [`${BUMP}fn once() : I32 => { let { bump } = B; bump(1I32) } let &{ n } = B; once(); *n`, InterpretTuffReason.ReferenceMisuse, "is written while n borrows it"],
])("interpretTuff(%p) fails with %p", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test("destructuring an out array of copy elements from a module copies it", () => {
  expect(outcomeOf(interpretAndCompileTuff(`module M { out let a = [1, 2]; } let { a } = M; 1`))).toMatchObject({ ok: true, value: 1 });
});
