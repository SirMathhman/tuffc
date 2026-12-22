import { expect, test } from "bun:test";
import { interpretTuff } from "./interpret-tuff.ts";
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

test('interpretTuff("{ let x = 2 + 3; x } * 4") returns 20', () => {
  expect(interpretTuff("{ let x = 2 + 3; x } * 4")).toBe(20);
});

test("a top-level let is visible to the final expression", () => {
  expect(interpretTuff("let x = 1; x")).toBe(1);
});

test("a let inside a block shadows an outer name only inside the block", () => {
  expect(interpretTuff("let x = 1; let y = { let x = 2; x }; x + y")).toBe(3);
});

test("a mut binding can be assigned, including from an inner block", () => {
  expect(interpretTuff("let mut x = 1; x = 2; { x = 3; x }")).toBe(3);
});

test("assigning to a binding declared without mut throws immutable-assignment", () => {
  expectInterpretError("let x = 1; x = 2; x", "immutable-assignment");
});

test("using a name that is not declared throws unknown-identifier", () => {
  expectInterpretError("x", "unknown-identifier");
});

test("assigning to a name that is not declared throws unknown-identifier", () => {
  expectInterpretError("y = 2; 1", "unknown-identifier");
});

test("a let statement at the end of input is malformed, with no final expression", () => {
  expectInterpretError("let x = 1;", "malformed-expression");
});

test("a trailing semicolon after the final expression is malformed", () => {
  expectInterpretError("{ 1; }", "malformed-expression");
});

test("let cannot be used as a name", () => {
  expectInterpretError("let let = 1; 1", "malformed-expression");
});
