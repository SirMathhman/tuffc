import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";

test("let mut x = 0; if (true) { x = 2; } else { x = 3; } x => 2", () => {
  expect(interpretTuff("let mut x = 0; if (true) { x = 2; } else { x = 3; } x")).toEqual(ok(2));
});

test.each<[string, number]>([
  ["let mut x = 0; if (false) { x = 2; } else { x = 3; } x", 3],
  ["let mut x = 0; if (false) { x = 2; } x", 0],
  ["let mut x = 0; if (true) x = 2; else x = 3; x", 2],
  ["let mut x = 0; if (false) x = 2; else x = 3; x", 3],
  ["let mut x = 0; if (1 < 2) { x = 5; } x", 5],
  ["if (true) 2 else 3", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(interpretTuff(input)).toEqual(ok(expected));
});

test("a non-boolean condition in the statement form is a type mismatch", () => {
  expect(interpretTuff("let mut x = 0; if (1) { x = 2; } x")).toMatchObject({
    ok: false,
    error: {
      reason: InterpretTuffReason.TypeMismatch,
      cause: expect.stringContaining("boolean is required"),
    },
  });
});

test("a let inside a bare branch is malformed", () => {
  expect(interpretTuff("if (true) let y = 1; 2")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.MalformedExpression },
  });
});

test("nested statement ifs parse in time linear in their length", () => {
  let source = "1";
  for (let depth = 0; depth < 30; depth++) source = `if (true) { ${source} } else 2`;

  const started = performance.now();
  expect(interpretTuff(source)).toEqual(ok(1));
  expect(performance.now() - started).toBeLessThan(100);
});

test("a statement if nested inside a block expression returns its value", () => {
  expect(interpretTuff("if (true) { if (true) { 1 } else 2 } else 3")).toEqual(ok(1));
});

test("an assignment in an untaken branch must match the variable's kind", () => {
  expect(interpretTuff("let mut x = 0; if (true) { x = 2; } else { x = true; } x")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TypeMismatch },
  });
  expect(interpretTuff("let mut x = 0; if (false) { x = true; } x")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TypeMismatch },
  });
  expect(interpretTuff("let mut x = 0; if (true) x = 2; else x = true; x")).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TypeMismatch },
  });
});

test("an unbraced assignment in a branch without its ; suggests adding it", () => {
  expect(interpretTuff("if (true) x = 2 else x = 3; x")).toMatchObject({
    ok: false,
    error: { fix: expect.stringMatching(/;/) },
  });
});

test("an empty statement-form if branch is valid", () => {
  expect(interpretTuff("let mut x = 0; if (true) { } else { x = 1; } x")).toEqual(ok(0));
});
