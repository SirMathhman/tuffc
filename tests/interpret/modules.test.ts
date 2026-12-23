import { expect, test } from "bun:test";
import { interpretAndCompileTuffModules, interpretTuff } from "../../index.ts";
import { InterpretTuffReason } from "../../src/diagnostics/diagnostic.ts";
import { ok } from "../../src/diagnostics/result.ts";

test('interpretAndCompileTuffModules("lib::Main", ...) returns the value of the entry module', () => {
  expect(interpretAndCompileTuffModules("lib::Main", { "lib::Main": "let x = 100; x" })).toEqual(ok(100));
});

test("an entry that names no source module is a diagnostic", () => {
  expect(interpretAndCompileTuffModules("constructor", { "lib::Main": "1" })).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.UnknownModule, cause: 'no source module is named "constructor"' },
  });
});

test("a source module that is not the entry is not read", () => {
  expect(interpretAndCompileTuffModules("lib::Main", { "lib::Main": "1", "lib::Other": "let" })).toEqual(ok(1));
});

test("an entry module fails as its source does on its own", () => {
  const alone = interpretTuff("missing");
  expect(alone.ok).toBe(false);
  expect(interpretAndCompileTuffModules("lib::Main", { "lib::Main": "missing" })).toEqual(alone);
});
