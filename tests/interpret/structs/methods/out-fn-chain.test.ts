import { expect, test } from "bun:test";
import { interpretTuff } from "../../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../../src/diagnostics/result.ts";

const COUNTER = `fn Counter() => {
  out let mut amount = 0;

  out fn increment(&mut Counter.this) : &mut Counter.this => {
    amount += 1;
    Counter.this
  }

  this
}
`;

test("an out fn that returns &mut its receiver can be chained on a call result", () => {
  expect(interpretTuff(`${COUNTER}\nCounter()\n  .increment()\n  .increment()\n  .amount`)).toEqual(ok(2));
});

test("a method that returns a reference to its receiver changes the caller's struct", () => {
  expect(interpretTuff(`${COUNTER}\nlet mut c = Counter();\nlet r = c.increment();\nr.amount`)).toEqual(ok(1));
});

test("a method call on a mut name changes the struct it holds", () => {
  expect(interpretTuff(`${COUNTER}\nlet mut c = Counter();\nc.increment();\nc.amount`)).toEqual(ok(1));
});

test("a reference returned by a method cannot outlive a later write to the receiver", () => {
  expect(interpretTuff(`${COUNTER}\nlet mut c = Counter();\nlet r = c.increment();\nc.increment();\nr.amount`)).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.ReferenceMisuse },
  });
});

test("a reference returned by a method on a temporary cannot be kept after the statement", () => {
  expect(interpretTuff(`${COUNTER}\nlet r = Counter().increment();\nr.amount`)).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.ReferenceMisuse },
  });
});

test("a method that changes its struct refuses a caller name that is not mut", () => {
  expect(interpretTuff(`${COUNTER}\nlet c = Counter();\nc.increment();\n1`)).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.ImmutableAssignment },
  });
});

test("a temporary at the end of a program is refused without showing its internal name", () => {
  const result = interpretTuff(`${COUNTER}\nCounter().increment()`);
  expect(result.ok).toBe(false);
  if (result.ok) return;

  expect(result.error.reason).toBe(InterpretTuffReason.ReferenceMisuse);
  expect(result.error.message).not.toContain("receiver 4");
});

test("a program that ends with a reference to a temporary is a type mismatch", () => {
  expect(interpretTuff(`${COUNTER}\nCounter().increment().increment()`)).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TypeMismatch },
  });
});
