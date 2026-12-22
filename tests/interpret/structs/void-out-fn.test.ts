import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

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
  expect(interpretTuff(program)).toEqual(ok(2));
});

test("a Void out fn with a one-line body changes the struct", () => {
  expect(interpretTuff("fn C() => { out let mut amount = 0; out fn inc() : Void => { amount += 1; }; this } let mut c = C(); c.inc(); c.inc(); c.amount")).toEqual(ok(2));
});

test.each<[string, InterpretTuffReason, string]>([
  ["fn C() => { out let mut amount = 0; out fn inc() : Void => { amount += 1; }; this } let c = C(); c.inc(); c.amount", InterpretTuffReason.ImmutableAssignment, "was declared without mut"],
  ["fn C() => { out let amount = 0; out fn inc() : Void => { amount += 1; }; this } let mut c = C(); c.inc(); c.amount", InterpretTuffReason.ImmutableAssignment, "was declared without mut"],
  ["fn C() => { out let mut amount = 0; out fn inc() : Void => { amount }; this } let mut c = C(); c.inc(); c.amount", InterpretTuffReason.TypeMismatch, "but its return type is Void"],
  ["fn C() => { out let mut amount = 0; out fn inc() : Void => { amount += 1; }; this } let mut c = C(); let x = c.inc(); 1", InterpretTuffReason.TypeMismatch, "gives Void, where a value is required"],
])("interpretTuff(%p) fails", (input, reason, cause) => {
  const result = interpretTuff(input);
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test.each<[string, number]>([
  ["1 + 2U8", 3],
  ["0I32 + 1", 1],
])("a plain number takes the sized type of the other operand in arithmetic: %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});
