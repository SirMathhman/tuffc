import { expect, test } from "bun:test";
import {
  interpretAndCompileTuff,
  MAX_SOURCE_LENGTH,
} from "../../../main/ts/interpret/interpret-tuff.ts";
import {
  FILES,
  InterpretTuffReason,
  type InterpretTuffError,
} from "../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok, type Result } from "../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../outcome.ts";

/** Runs interpretTuff once and asserts it fails with an InterpretTuffError of the given reason. */
function expectInterpretError(
  input: string,
  reason: InterpretTuffReason,
): InterpretTuffError {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error(`expected ${JSON.stringify(input)} to fail`);

  expect(result.error.reason).toBe(reason);
  return result.error;
}

test('interpretTuff("1") returns 1', () => {
  expect(outcomeOf(interpretAndCompileTuff("1"))).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("let x = true; x") returns 1', () => {
  expect(outcomeOf(interpretAndCompileTuff("let x = true; x"))).toEqual({ ok: true, value: 1 });
});

test('interpretTuff("let x = false; x") returns 0', () => {
  expect(outcomeOf(interpretAndCompileTuff("let x = false; x"))).toEqual({ ok: true, value: 0 });
});

test("a boolean can be read through a reference", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x = true; let y = &x; *y"))).toEqual({ ok: true, value: 1 });
});

test("boolean arithmetic returns a type-mismatch diagnostic", () => {
  const error = expectInterpretError("true + 1", InterpretTuffReason.TypeMismatch);
  expect(error.cause).toContain("boolean");
});

test("assignment preserves the binding's value kind", () => {
  const error = expectInterpretError(
    "let mut x = 1; x = true; x",
    InterpretTuffReason.TypeMismatch,
  );
  expect(error.cause).toContain("x holds a number");
});

test("reference assignment identifies the value reached through the reference", () => {
  const error = expectInterpretError(
    "let mut x = 1; let y = &mut x; *y = true; x",
    InterpretTuffReason.TypeMismatch,
  );
  expect(error.cause).toContain("the value reached through *y holds a number");
});

test("interpretTuff accepts leading zeros", () => {
  expect(outcomeOf(interpretAndCompileTuff("007"))).toEqual({ ok: true, value: 7 });
});

test("interpretTuff returns the largest safe integer exactly", () => {
  expect(outcomeOf(interpretAndCompileTuff("9007199254740991"))).toEqual(
    { ok: true, value: Number.MAX_SAFE_INTEGER },
  );
});

test.each(["1.5", "1 \u0001", "#"])(
  "interpretTuff rejects %p as an unknown character",
  (input) => {
    expectInterpretError(input, InterpretTuffReason.UnknownCharacter);
  },
);

test("a leading minus negates its operand, so -3 gives -3", () => {
  expect(outcomeOf(interpretAndCompileTuff("-3"))).toEqual({ ok: true, value: -3 });
});

test.each([""])(
  "interpretTuff rejects %p as a malformed expression",
  (input) => {
    expectInterpretError(input, InterpretTuffReason.MalformedExpression);
  },
);

test("the not-a-digit diagnostic names the character, its line and column, the file, and the fix", () => {
  expect(expectInterpretError("#", InterpretTuffReason.UnknownCharacter).message).toMatch(
    /src\/main\/ts\/core\/syntax\/base\/tokenize\.ts[\s\S]*Cause: found "#" at line 1, column 1[\s\S]*Fix:/,
  );
});

test("interpretTuff rejects integers above the safe range instead of rounding them", () => {
  expectInterpretError("9007199254740993", InterpretTuffReason.TooLarge);
});

test("interpretTuff rejects input longer than MAX_SOURCE_LENGTH", () => {
  expectInterpretError("1".repeat(MAX_SOURCE_LENGTH + 1), InterpretTuffReason.TooLong);
});

test("the diagnostic for a very long input stays under 210 characters", () => {
  const error = expectInterpretError("5".repeat(MAX_SOURCE_LENGTH + 1), InterpretTuffReason.TooLong);
  expect(error.message.length).toBeLessThan(210);
});

test.each([
  ["1 + 2", 3],
  ["1+2", 3],
  ["  1  +  2 ", 3],
  ["1 + 2 + 3", 6],
  ["1 - 2", -1],
  ["2 * 3", 6],
  ["7 / 2", 3],
  ["1 + 2 * 3", 7],
  ["8 / 2 / 2", 2],
])("interpretTuff(%p) evaluates the expression", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test("interpretTuff throws division-by-zero for a zero divisor", () => {
  expectInterpretError("1 / 0", InterpretTuffReason.DivisionByZero);
});

test("interpretTuff rejects an intermediate result outside the safe range", () => {
  expectInterpretError("9007199254740991 + 1", InterpretTuffReason.TooLarge);
});

test.each(["1 +", "1 + + 2", "* 2"])(
  "interpretTuff rejects malformed expression %p",
  (input) => {
    expectInterpretError(input, InterpretTuffReason.MalformedExpression);
  },
);

test.each(["1 2", "2 3 * 4", "1 + 2 3"])(
  "interpretTuff rejects trailing tokens in %p instead of ignoring them",
  (input) => {
    const error = expectInterpretError(input, InterpretTuffReason.MalformedExpression);
    expect(error.file).toBe("src/main/ts/core/syntax/parse.ts");
  },
);

test("interpretTuff rejects a product outside the safe range", () => {
  expectInterpretError("9007199254740991 * 2", InterpretTuffReason.TooLarge);
});

test("interpretTuff evaluates zero divided by a number as zero", () => {
  expect(outcomeOf(interpretAndCompileTuff("0 / 5"))).toEqual({ ok: true, value: 0 });
});

test("interpretTuff divides before subtracting", () => {
  expect(outcomeOf(interpretAndCompileTuff("1 - 5 / 2"))).toEqual({ ok: true, value: -1 });
});

test("interpretTuff rejects whitespace-only input as a malformed expression", () => {
  expectInterpretError("   ", InterpretTuffReason.MalformedExpression);
});

test("interpretTuff accepts a leading tab", () => {
  expect(outcomeOf(interpretAndCompileTuff("\t1"))).toEqual({ ok: true, value: 1 });
});

test.each([
  ["(1 + 2) * 3", 9],
  ["1 + (2 * 3)", 7],
  ["2 * (3 + 4)", 14],
  ["((1))", 1],
])("interpretTuff(%p) evaluates parentheses", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each(["(1", "1)", "()", ")("])(
  "interpretTuff rejects malformed parentheses in %p",
  (input) => {
    expectInterpretError(input, InterpretTuffReason.MalformedExpression);
  },
);

test("interpretTuff rejects empty parentheses with a cause that names them", () => {
  const error = expectInterpretError("()", InterpretTuffReason.MalformedExpression);
  expect(error.message).toContain("empty parentheses");
});

test("interpretTuff accepts nesting at the exact input-cap boundary", () => {
  expect(outcomeOf(interpretAndCompileTuff("(".repeat(511) + "1" + ")".repeat(511)))).toEqual({ ok: true, value: 1 });
});

test("interpretTuff accepts a left-deep chain of 512 terms", () => {
  expect(outcomeOf(interpretAndCompileTuff("1+".repeat(511) + "1"))).toEqual({ ok: true, value: 512 });
});

test.each([
  ["{ 2 + 3 } * 4", 20],
  ["{ 1 + ( 2 * 3 ) }", 7],
])("interpretTuff(%p) groups with braces", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each(["{1)", "(1}", "{}", "}"])(
  "interpretTuff rejects malformed braces in %p",
  (input) => {
    expectInterpretError(input, InterpretTuffReason.MalformedExpression);
  },
);

test("the error for empty input names the fix as a sample expression", () => {
  expect(expectInterpretError("", InterpretTuffReason.MalformedExpression).fix).toContain(
    "1 + 2",
  );
});

test("the error for an unknown character keeps its cause and its message", () => {
  const error = expectInterpretError("#", InterpretTuffReason.UnknownCharacter);
  expect(error.cause).toContain('found "#" at line 1, column 1');
  expect(error.message).toContain(error.cause);
  expect(error.message).toContain(error.fix);
});

test("interpretTuff returns the Result type that the public entry exports", () => {
  const result: Result<number, InterpretTuffError> = interpretAndCompileTuff("1");
  expect(outcomeOf(result)).toEqual({ ok: true, value: 1 });
});

test.each<[string, string, InterpretTuffReason]>([
  ["#", FILES.tokenize, InterpretTuffReason.UnknownCharacter],
  ["1 +", FILES.parse, InterpretTuffReason.MalformedExpression],
  ["x", FILES.check, InterpretTuffReason.UnknownIdentifier],
  ["1".repeat(MAX_SOURCE_LENGTH + 1), FILES.interpretTuff, InterpretTuffReason.TooLong],
])("the error for %p names its stage file %p", (input, file, reason) => {
  expect(expectInterpretError(input, reason).file).toBe(file);
});
