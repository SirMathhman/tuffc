import { expect, test } from "bun:test";
import { interpretAndCompileTuffModules } from "../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../src/diagnostics/diagnostic.ts";
import { ok } from "../../src/diagnostics/result.ts";

test('interpretAndCompileTuffModules("lib::Main", ...) returns the value of the entry module', () => {
  expect(interpretAndCompileTuffModules("lib::Main", { "lib::Main": "let x = 100; x" })).toEqual(ok(100));
});

test("an entry that names no module is a diagnostic", () => {
  expect(interpretAndCompileTuffModules("constructor", { "lib::Main": "1" })).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.UnknownIdentifier, cause: 'no module is named "constructor"' },
  });
});
