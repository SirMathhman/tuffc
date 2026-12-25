import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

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
  expect(outcomeOf(interpretAndCompileTuff(`${COUNTER}\nCounter()\n  .increment()\n  .increment()\n  .amount`))).toEqual({ ok: true, value: 2 });
});

test("a method that returns a reference to its receiver changes the caller's struct", () => {
  expect(outcomeOf(interpretAndCompileTuff(`${COUNTER}\nlet mut c = Counter();\nlet r = c.increment();\nr.amount`))).toEqual({ ok: true, value: 1 });
});

test("a method call on a mut name changes the struct it holds", () => {
  expect(outcomeOf(interpretAndCompileTuff(`${COUNTER}\nlet mut c = Counter();\nc.increment();\nc.amount`))).toEqual({ ok: true, value: 1 });
});

test("a reference returned by a method cannot outlive a later write to the receiver", () => {
  expect(outcomeOf(interpretAndCompileTuff(`${COUNTER}\nlet mut c = Counter();\nlet r = c.increment();\nc.increment();\nr.amount`))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.ReferenceMisuse },
  });
});

test("a reference returned by a method on a temporary cannot be kept after the statement", () => {
  expect(outcomeOf(interpretAndCompileTuff(`${COUNTER}\nlet r = Counter().increment();\nr.amount`))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.ReferenceMisuse },
  });
});

test("a method that changes its struct refuses a caller name that is not mut", () => {
  expect(outcomeOf(interpretAndCompileTuff(`${COUNTER}\nlet c = Counter();\nc.increment();\n1`))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.ImmutableAssignment },
  });
});

test("a temporary at the end of a program is refused without showing its internal name", () => {
  const result = outcomeOf(interpretAndCompileTuff(`${COUNTER}\nCounter().increment()`));
  expect(result.ok).toBe(false);
  if (result.ok) return;

  expect(result.error.reason).toBe(InterpretTuffReason.ReferenceMisuse);
  expect(result.error.message).not.toContain("receiver 4");
});

test("a program that ends with a reference to a temporary is a reference misuse", () => {
  expect(outcomeOf(interpretAndCompileTuff(`${COUNTER}\nCounter().increment().increment()`))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.ReferenceMisuse },
  });
});
