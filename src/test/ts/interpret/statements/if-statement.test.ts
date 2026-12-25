import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../outcome.ts";

test("let mut x = 0; if (true) { x = 2; } else { x = 3; } x => 2", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 0; if (true) { x = 2; } else { x = 3; } x"))).toEqual({ ok: true, value: 2 });
});

test.each<[string, number]>([
  ["let mut x = 0; if (false) { x = 2; } else { x = 3; } x", 3],
  ["let mut x = 0; if (false) { x = 2; } x", 0],
  ["let mut x = 0; if (true) x = 2; else x = 3; x", 2],
  ["let mut x = 0; if (false) x = 2; else x = 3; x", 3],
  ["let mut x = 0; if (1 < 2) { x = 5; } x", 5],
  ["if (true) 2 else 3", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test("a non-boolean condition in the statement form is a type mismatch", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 0; if (1) { x = 2; } x"))).toMatchObject({
    ok: false,
    error: {
      reason: InterpretTuffReason.TypeMismatch,
      cause: expect.stringContaining("boolean is required"),
    },
  });
});

test("a let inside a bare branch is malformed", () => {
  expect(outcomeOf(interpretAndCompileTuff("if (true) let y = 1; 2"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});

test("nested statement ifs parse in time linear in their length", () => {
  let source = "1";
  for (let depth = 0; depth < 30; depth++) source = `if (true) { ${source} } else 2`;

  const started = performance.now();
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value: 1 });
  expect(performance.now() - started).toBeLessThan(100);
});

test("a statement if nested inside a block expression returns its value", () => {
  expect(outcomeOf(interpretAndCompileTuff("if (true) { if (true) { 1 } else 2 } else 3"))).toEqual({ ok: true, value: 1 });
});

test("an assignment in an untaken branch must match the variable's kind", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 0; if (true) { x = 2; } else { x = true; } x"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TypeMismatch },
  });
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 0; if (false) { x = true; } x"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TypeMismatch },
  });
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 0; if (true) x = 2; else x = true; x"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TypeMismatch },
  });
});

test("an unbraced assignment in a branch without its ; suggests adding it", () => {
  expect(outcomeOf(interpretAndCompileTuff("if (true) x = 2 else x = 3; x"))).toMatchObject({
    ok: false,
    error: { fix: expect.stringMatching(/;/) },
  });
});

test("an empty statement-form if branch is valid", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut x = 0; if (true) { } else { x = 1; } x"))).toEqual({ ok: true, value: 0 });
});

const BUMP = "let mut x = 0; fn bump() : Void => { x = 1; }; ";

test.each<[string, number]>([
  [`${BUMP}if (true) bump(); x`, 1],
  [`${BUMP}if (false) bump(); x`, 0],
  [`${BUMP}if (false) x = 2; else bump(); x`, 1],
  [`${BUMP}if (false) bump(); else x = 2; x`, 2],
])("interpretTuff(%p) runs a bare call branch, giving %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test("a bare statement branch beside a value branch is malformed", () => {
  expect(outcomeOf(interpretAndCompileTuff(`${BUMP}if (true) bump(); else 2`))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});

const RUN = `${BUMP}fn run(f : () => Void) : Void => { f(); }; `;

test("a bare branch may not hold a block expression (reviewer-provided)", () => {
  expect(outcomeOf(interpretAndCompileTuff("if (true) ({ 1 }); 1"))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
});

test.each<[string, number]>([
  [`${RUN}if (true) run(() => { bump(); }); x`, 1],
  [`${BUMP}if (false) bump(); else if (true) bump(); x`, 1],
  [`${BUMP}if (false) { bump(); } else if (true) { bump(); } x`, 1],
  [`${BUMP}if (false) { x = 3; } else if (true) x = 2; x`, 2],
  [`${BUMP}if (true) if (false) bump(); else x = 2; x`, 2],
  ["let v = if (false) 1 else if (true) 2 else 3; v", 2],
])("interpretTuff(%p) is ok with %p (reviewer-provided)", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<string>([`${BUMP}if (true) bump() x`, `${BUMP}{ if (true) bump() } x`])("interpretTuff(%p) suggests ; (reviewer-provided)", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { fix: expect.stringContaining('";"') } });
});

test("a compound assignment to an element in a bare branch is named (reviewer-provided)", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut a = [1]; if (true) a[0] += 1; 1"))).toMatchObject({ ok: false, error: { cause: expect.stringContaining("compound assignment") } });
});
