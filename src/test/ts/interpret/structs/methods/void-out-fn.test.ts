import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { guarded } from "../../../guards.ts";
import { outcomeOf } from "../../../outcome.ts";

test("a Void out fn changes the out let of the struct its caller's mut name holds", () => {
  const program = `fn Counter() => {
  out let mut amount = 0;

  out fn increment() : Void => {
    amount += 1;
  }

  this
}

let mut counter = Counter();
counter.increment();
counter.increment();
counter.amount`;
  expect(outcomeOf(interpretAndCompileTuff(guarded(program)))).toEqual({ ok: true, value: 2 });
});

test("a Void out fn with a one-line body changes the struct", () => {
  expect(outcomeOf(interpretAndCompileTuff("fn C() => { out let mut amount = 0; out fn inc() : Void => { amount += 1; }; this } let mut c = C(); c.inc(); c.inc(); c.amount"))).toEqual({ ok: true, value: 2 });
});

test.each<[string, InterpretTuffReason, string]>([
  ["fn C() => { out let mut amount = 0; out fn inc() : Void => { amount += 1; }; this } let c = C(); c.inc(); c.amount", InterpretTuffReason.ImmutableAssignment, "was declared without mut"],
  ["fn C() => { out let amount = 0; out fn inc() : Void => { amount += 1; }; this } let mut c = C(); c.inc(); c.amount", InterpretTuffReason.ImmutableAssignment, "was declared without mut"],
  ["fn C() => { out let mut amount = 0; out fn inc() : Void => { amount }; this } let mut c = C(); c.inc(); c.amount", InterpretTuffReason.TypeMismatch, "but its return type is Void"],
  ["fn C() => { out let mut amount = 0; out fn inc() : Void => { amount += 1; }; this } let mut c = C(); let x = c.inc(); 1", InterpretTuffReason.TypeMismatch, "gives Void, where a value is required"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(guarded(input)));
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test.each<[string, number]>([
  ["1 + 2U8", 3],
  ["0I32 + 1", 1],
])("a plain number takes the sized type of the other operand in arithmetic: %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(guarded(input)))).toEqual({ ok: true, value: expected });
});

test("a Void out fn call writes its receiver, so a live shared reference to it is a misuse (reviewer-provided)", () => {
  const result = outcomeOf(interpretAndCompileTuff("fn Counter() => { fn plusI32(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } if (b <= 0I32 && a >= I32::MIN - b) { return a + b; } 0I32 } out let mut amount = 0I32; out fn increment() : Void => { amount = plusI32(amount, 1I32); } this } let mut c = Counter(); let r = &c; c.increment(); r.amount"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.ReferenceMisuse } });
});

test("a reference taken after a Void out fn call is ordinary use (reviewer-provided)", () => {
  expect(outcomeOf(interpretAndCompileTuff("fn Counter() => { fn plusI32(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } if (b <= 0I32 && a >= I32::MIN - b) { return a + b; } 0I32 } out let mut amount = 0I32; out fn increment() : Void => { amount = plusI32(amount, 1I32); } this } let mut c = Counter(); c.increment(); let r = &c; r.amount"))).toEqual({ ok: true, value: 1 });
});

test("a plain number assigned to an out let takes its sized type (reviewer-provided)", () => {
  expect(outcomeOf(interpretAndCompileTuff("fn Counter() => { out let mut amount = 0; out fn set() : Void => { amount = 9; } this } let mut c = Counter(); c.set(); c.amount + 0"))).toEqual({ ok: true, value: 9 });
});

test("an out let without mut is refused when checked, before any call (reviewer-provided)", () => {
  const result = outcomeOf(interpretAndCompileTuff("fn Counter() => { out let amount = 0; out fn increment() : Void => { amount += 1; } this } 1"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.ImmutableAssignment } });
});

test("a plain number is refused in a comparison with a sized out let (reviewer-provided)", () => {
  const result = outcomeOf(interpretAndCompileTuff("fn Counter() => { out let mut amount = 0; out fn increment() : Void => { amount += 1; } this } let mut c = Counter(); c.amount == 1"));
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch } });
});
