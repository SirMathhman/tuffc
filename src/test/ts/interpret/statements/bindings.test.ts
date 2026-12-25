import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import {
  InterpretTuffReason,
  type InterpretTuffError,
} from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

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

test('interpretTuff("{ let x = 2 + 3; x } * 4") returns 20', () => {
  expect(outcomeOf(interpretAndCompileTuff("{ let x = 2 + 3; x } * 4"))).toEqual({ ok: true, value: 20 });
});

test("a top-level let is visible to the final expression", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x = 1; x"))).toEqual({ ok: true, value: 1 });
});

test("a let inside a block shadows an outer name only inside the block", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x = 1; let y = { let x = 2; x }; x + y"))).toEqual(
    { ok: true, value: 3 },
  );
});

test("a mut binding can be assigned, including from an inner block", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 1; x = 2; { x = 3; x }"))).toEqual({ ok: true, value: 3 });
});

test("assigning to a binding declared without mut throws immutable-assignment", () => {
  expectInterpretError("let x = 1; x = 2; x", InterpretTuffReason.ImmutableAssignment);
});

test("using a name that is not declared throws unknown-identifier", () => {
  expectInterpretError("x", InterpretTuffReason.UnknownIdentifier);
});

test("assigning to a name that is not declared throws unknown-identifier", () => {
  expectInterpretError("y = 2; 1", InterpretTuffReason.UnknownIdentifier);
});

test("a let statement at the end of input is malformed, with no final expression", () => {
  expectInterpretError("let x = 1;", InterpretTuffReason.MalformedExpression);
});

test("a trailing semicolon after the final expression is malformed", () => {
  expectInterpretError("{ 1; }", InterpretTuffReason.MalformedExpression);
});

test("let cannot be used as a name", () => {
  expectInterpretError("let let = 1; 1", InterpretTuffReason.MalformedExpression);
});

test("a later let of the same name at the same level shadows the earlier one", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x = 1; let x = 2; x"))).toEqual({ ok: true, value: 2 });
});

test("assignment reads the current value of a mut binding", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 1; x = x + 1; x"))).toEqual({ ok: true, value: 2 });
});

test("a let initializer sees the outer binding of the same name", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x = 1; { let x = x + 1; x }"))).toEqual({ ok: true, value: 2 });
});

test("names may contain digits after the first character", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x1 = 1; x1"))).toEqual({ ok: true, value: 1 });
});

test("an expression statement is evaluated and its value discarded", () => {
  expect(outcomeOf(interpretAndCompileTuff("1; 2"))).toEqual({ ok: true, value: 2 });
});

test("a block expression cannot start a statement", () => {
  expectInterpretError(
    "let mut x = 1; { x = 2; 0 }; x",
    InterpretTuffReason.MalformedExpression,
  );
});

test("a block statement needs no semicolon and runs its assignments", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 1; { x = 2; } x"))).toEqual({ ok: true, value: 2 });
});

test("a block statement cannot be followed by a stray semicolon", () => {
  expectInterpretError("{ let x = 1; }; 2", InterpretTuffReason.MalformedExpression);
});

/** Runs interpretTuff and returns the message of the error it fails with. */
function messageOf(input: string): string {
  const result = outcomeOf(interpretAndCompileTuff(input));
  if (result.ok) throw new Error(`expected ${JSON.stringify(input)} to fail`);

  return result.error.message;
}

test("a program ending in a statement says how to add a final expression", () => {
  expect(messageOf("{ 1; }")).toContain("{ 1; 2 }");
});

test("a semicolon after a block expression says how to fix it", () => {
  expect(messageOf("{ 1 }; 3")).toContain('remove the ";"');
});

test("a statement that contains a block expression cannot end with a semicolon", () => {
  expectInterpretError("{ 1 } * 2; 3", InterpretTuffReason.MalformedExpression);
  expectInterpretError("1 + { 2 }; 3", InterpretTuffReason.MalformedExpression);
});

test("a program with 100 let statements evaluates the last name", () => {
  const name = (i: number): string =>
    String.fromCharCode(97 + Math.floor(i / 26)) +
    String.fromCharCode(97 + (i % 26));
  const lets = Array.from({ length: 100 }, (_, i) => `let ${name(i)}=1;`);
  const source = `${lets.join(" ")} ${name(99)}`;
  expect(source.length).toBeLessThanOrEqual(1024);
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value: 1 });
});

test("a shared reference reads the value of the name it borrows", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x = 1; let y = &x; *y"))).toEqual({ ok: true, value: 1 });
});

test("a mutable reference writes through to the name it borrows", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 1; let y = &mut x; *y = 2; x"))).toEqual(
    { ok: true, value: 2 },
  );
});

test("a write to a name conflicts with a shared reference that is used later", () => {
  expectInterpretError("let mut x = 1; let y = &x; x = 5; *y", InterpretTuffReason.ReferenceMisuse);
});

test("a reference can be used in arithmetic after dereferencing", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x = 2; let y = &x; *y * 3"))).toEqual({ ok: true, value: 6 });
});

test("&mut of an immutable name is rejected", () => {
  expectInterpretError("let x = 1; let y = &mut x; 0", InterpretTuffReason.ImmutableAssignment);
});

test("writing through a shared reference is rejected", () => {
  expectInterpretError(
    "let mut x = 1; let y = &x; *y = 2; x",
    InterpretTuffReason.ImmutableAssignment,
  );
});

test("dereferencing a number is rejected", () => {
  expectInterpretError("let x = 1; let v = *x; 0", InterpretTuffReason.ReferenceMisuse);
});

test("reading a reference as a number is rejected", () => {
  expectInterpretError("let x = 1; let y = &x; y", InterpretTuffReason.TypeMismatch);
});

test("a pointer to a pointer reads the number at the end of the chain", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x = 1; let y = &x; let z = &y; **z"))).toEqual(
    { ok: true, value: 1 },
  );
});

test("a pointer to a pointer writes through a mutable reference", () => {
  expect(
    outcomeOf(interpretAndCompileTuff("let mut x = 1; let mut y = &mut x; let z = &y; **z = 2; x")),
  ).toEqual({ ok: true, value: 2 });
});

test("a pointer to a pointer cannot write through a shared reference", () => {
  expectInterpretError(
    "let mut x = 1; let y = &x; let z = &y; **z = 2; x",
    InterpretTuffReason.ImmutableAssignment,
  );
});

test("a shared reference later in a pointer chain does not block a write", () => {
  expect(
    outcomeOf(interpretAndCompileTuff("let mut x = 1; let mut y = &mut x; let z = &y; let w = &z; ***w = 5; x")),
  ).toEqual({ ok: true, value: 5 });
});

test("a pointer to a pointer cannot be dereferenced past its value", () => {
  expectInterpretError("let x = 1; let y = &x; let v = **y; 0", InterpretTuffReason.ReferenceMisuse);
});

test("a pointer chain that stops at a reference reads that reference, as in Rust", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x = 1; let y = &x; let z = &y; let v = *z; 0"))).toMatchObject({ ok: true, value: 0 });
});

test("a pointer chain cannot write a reference", () => {
  expectInterpretError(
    "let mut x = 1; let mut y = &mut x; let mut z = &mut y; *z = 2; x",
    InterpretTuffReason.TypeMismatch,
  );
});

test("a mutable borrow of an immutable reference is rejected", () => {
  expectInterpretError(
    "let mut x = 1; let y = &mut x; let z = &mut y; **z = 2; x",
    InterpretTuffReason.ImmutableAssignment,
  );
});

test("a deref chain longer than its references is rejected", () => {
  expectInterpretError(
    "let mut x = 1; let mut y = &mut x; 2 * **y",
    InterpretTuffReason.ReferenceMisuse,
  );
});

test("assigning to a reference name directly is rejected", () => {
  expectInterpretError(
    "let x = 1; let mut y = &x; y = 3; x",
    InterpretTuffReason.ReferenceMisuse,
  );
});

test("dereferencing an unknown name is rejected", () => {
  expectInterpretError("*q", InterpretTuffReason.UnknownIdentifier);
});

test("& cannot be used inside an expression", () => {
  expectInterpretError("let x = 1; &x + 1", InterpretTuffReason.MalformedExpression);
});
