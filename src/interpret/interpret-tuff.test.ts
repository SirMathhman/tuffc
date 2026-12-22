import { expect, test } from "bun:test";
import { interpretTuff, MAX_SOURCE_LENGTH } from "./interpret-tuff.ts";
import {
  InterpretTuffError,
  type InterpretTuffReason,
} from "../diagnostics/interpret-tuff-error.ts";

/** Runs interpretTuff once and asserts it throws an InterpretTuffError with the given reason. */
function expectInterpretError(
  input: string,
  reason: InterpretTuffReason,
): InterpretTuffError {
  let caught: unknown;
  try {
    interpretTuff(input);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(InterpretTuffError);
  expect((caught as InterpretTuffError).reason).toBe(reason);
  return caught as InterpretTuffError;
}

test('interpretTuff("1") returns 1', () => {
  expect(interpretTuff("1")).toBe(1);
});

test("interpretTuff accepts leading zeros", () => {
  expect(interpretTuff("007")).toBe(7);
});

test("interpretTuff returns the largest safe integer exactly", () => {
  expect(interpretTuff("9007199254740991")).toBe(Number.MAX_SAFE_INTEGER);
});

test.each(["1.5", "1\n", "abc"])(
  "interpretTuff rejects %p as an unknown character",
  (input) => {
    expectInterpretError(input, "unknown-character");
  },
);

test.each(["", "-3"])(
  "interpretTuff rejects %p as a malformed expression",
  (input) => {
    expectInterpretError(input, "malformed-expression");
  },
);

test("the not-a-digit diagnostic names the character, its index, the file, and the fix", () => {
  expect(() => interpretTuff("abc")).toThrow(
    /src\/interpret\/tokenize\.ts.*Cause: found "a" at index 0.*Fix:/,
  );
});

test("interpretTuff rejects integers above the safe range instead of rounding them", () => {
  expectInterpretError("9007199254740993", "too-large");
});

test("interpretTuff rejects input longer than MAX_SOURCE_LENGTH", () => {
  expectInterpretError("1".repeat(MAX_SOURCE_LENGTH + 1), "too-long");
});

test("the diagnostic for a very long input stays under 200 characters", () => {
  try {
    interpretTuff("5".repeat(5000));
    expect.unreachable("expected an error");
  } catch (error) {
    expect((error as Error).message.length).toBeLessThan(200);
  }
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
  expect(interpretTuff(input)).toBe(expected);
});

test("interpretTuff throws division-by-zero for a zero divisor", () => {
  expectInterpretError("1 / 0", "division-by-zero");
});

test("interpretTuff rejects an intermediate result outside the safe range", () => {
  expectInterpretError("9007199254740991 + 1", "too-large");
});

test.each(["1 +", "1 + + 2", "* 2"])(
  "interpretTuff rejects malformed expression %p",
  (input) => {
    expectInterpretError(input, "malformed-expression");
  },
);

test.each(["1 2", "2 3 * 4", "1 + 2 3"])(
  "interpretTuff rejects trailing tokens in %p instead of ignoring them",
  (input) => {
    const error = expectInterpretError(input, "malformed-expression");
    expect(error.file).toBe("src/interpret/parse.ts");
  },
);

test("interpretTuff rejects a product outside the safe range", () => {
  expectInterpretError("9007199254740991 * 2", "too-large");
});

test("interpretTuff evaluates zero divided by a number as zero", () => {
  expect(interpretTuff("0 / 5")).toBe(0);
});

test("interpretTuff divides before subtracting", () => {
  expect(interpretTuff("1 - 5 / 2")).toBe(-1);
});

test("interpretTuff rejects whitespace-only input as a malformed expression", () => {
  expectInterpretError("   ", "malformed-expression");
});

test("interpretTuff accepts a leading tab", () => {
  expect(interpretTuff("\t1")).toBe(1);
});

test.each([
  ["(1 + 2) * 3", 9],
  ["1 + (2 * 3)", 7],
  ["2 * (3 + 4)", 14],
  ["((1))", 1],
])("interpretTuff(%p) evaluates parentheses", (input, expected) => {
  expect(interpretTuff(input)).toBe(expected);
});

test.each(["(1", "1)", "()", ")("])(
  "interpretTuff rejects malformed parentheses in %p",
  (input) => {
    expectInterpretError(input, "malformed-expression");
  },
);

test("interpretTuff rejects empty parentheses with a cause that names them", () => {
  const error = expectInterpretError("()", "malformed-expression");
  expect(error.message).toContain("empty parentheses");
});

test("interpretTuff accepts nesting at the exact input-cap boundary", () => {
  expect(interpretTuff("(".repeat(511) + "1" + ")".repeat(511))).toBe(1);
});

test("interpretTuff accepts a left-deep chain of 512 terms", () => {
  expect(interpretTuff("1+".repeat(511) + "1")).toBe(512);
});

test.each([
  ["{ 2 + 3 } * 4", 20],
  ["{ 1 + ( 2 * 3 ) }", 7],
])("interpretTuff(%p) groups with braces", (input, expected) => {
  expect(interpretTuff(input)).toBe(expected);
});

test.each(["{1)", "(1}", "{}", "}"])(
  "interpretTuff rejects malformed braces in %p",
  (input) => {
    expectInterpretError(input, "malformed-expression");
  },
);
