import { expect, test } from "bun:test";
import { InterpretTuffReason } from "../../../main/ts/core/diagnostics/diagnostic.ts";
import { interpretAndCompileTuff } from "../../../main/ts/interpret/interpret-tuff.ts";
import { ok } from "../../../main/ts/core/diagnostics/result.ts";

test.each([
  ["(".repeat(1025) + "1" + ")".repeat(1025)],
  ["{".repeat(30000) + "1" + "}".repeat(30000)],
  ["1+".repeat(30000) + "1"],
  ["!".repeat(60000) + "true"],
  ["if (false) 1 " + "else if (false) 1 ".repeat(3000) + "else 2"],
])("source nested too deeply is a diagnostic, never a thrown error (%#)", (source) => {
  expect(interpretAndCompileTuff(source)).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TooDeep } });
});

test("a long flat program within the size limit runs", () => {
  expect(interpretAndCompileTuff("let mut a = 0;" + "a += 1;".repeat(8000) + "a")).toEqual(ok(8000));
});

test("nesting that adds up across calls is a diagnostic, never a thrown error", () => {
  let source = "fn f0() : I32 => 1I32;";
  for (let i = 1; i < 60; i++) source += `fn f${i}() : I32 => f${i - 1}()${"-1".repeat(500)};`;

  expect(interpretAndCompileTuff(`${source}f59()`)).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TooDeep } });
});
