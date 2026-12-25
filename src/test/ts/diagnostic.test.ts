import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason, interpretError } from "../../main/ts/core/diagnostics/diagnostic.ts";
import { outcomeOf } from "./outcome.ts";

test("interpretError keeps cause, why, and fix apart and joins them in the message", () => {
  const error = interpretError(
    InterpretTuffReason.TypeMismatch,
    "src/main/ts/example.ts",
    "1 + true",
    "a boolean is used with +",
    "+ acts on numbers, and a boolean is not one.",
    "use numbers, such as 1 + 2.",
  );

  expect(error.cause).toBe("a boolean is used with +");
  expect(error.why).toBe("+ acts on numbers, and a boolean is not one.");
  expect(error.fix).toBe("use numbers, such as 1 + 2.");
  expect(error.message).toBe(
    'interpretTuff failed in src/main/ts/example.ts on input "1 + true". Cause: a boolean is used with +. Why: + acts on numbers, and a boolean is not one. Fix: use numbers, such as 1 + 2.',
  );
});

// Each program fails at a different stage and with a different reason, so together they reach every kind of diagnostic.
test.each([
  "#",
  "",
  "1".repeat(1025),
  "1 / 0",
  "256U8",
  "x",
  "let x = 1; x = 2; x",
  "let x: U8 = 1U16; x",
  "[1, true]",
  "let a = [1, 2]; a[5]",
  "fn f(x: I32) : I32 => x; f(1, 2)",
  "fn f(x: I32) : I32 => x; g(1)",
  "struct P { x : I32 } P { y : 1 }",
  "1 +",
  "if (1) 2 else 3",
  "true + 1",
  "type B = U8; B",
  "let r = &1; r",
])("every diagnostic for %p has a cause, a why, and a fix", (program) => {
  const result = outcomeOf(interpretAndCompileTuff(program));
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("expected the program to fail");

  const { cause, why, fix, message } = result.error;
  expect(cause.length).toBeGreaterThan(0);
  expect(why.length).toBeGreaterThan(0);
  expect(fix.length).toBeGreaterThan(0);
  expect(message.indexOf("Cause: ")).toBeLessThan(message.indexOf(" Why: "));
  expect(message.indexOf(" Why: ")).toBeLessThan(message.indexOf(" Fix: "));
});
