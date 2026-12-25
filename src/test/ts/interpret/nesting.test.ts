import { expect, test } from "bun:test";
import { InterpretTuffReason } from "../../../main/ts/core/diagnostics/diagnostic.ts";
import { interpretAndCompileTuff } from "../../../main/ts/interpret/interpret-tuff.ts";
import { guarded } from "../guards.ts";
import { ok } from "../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../outcome.ts";

test.each([
  ["(".repeat(1025) + "1" + ")".repeat(1025)],
  ["{".repeat(30000) + "1" + "}".repeat(30000)],
  ["1+".repeat(30000) + "1"],
  ["!".repeat(60000) + "true"],
  ["if (false) 1 " + "else if (false) 1 ".repeat(3000) + "else 2"],
])("source nested too deeply is a diagnostic, never a thrown error (%#)", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TooDeep } });
});

test("a long flat program within the size limit runs", () => {
  expect(outcomeOf(interpretAndCompileTuff("let mut a = 0;" + "a += 1;".repeat(8000) + "a"))).toEqual({ ok: true, value: 8000 });
});

test("nesting that adds up across calls is a diagnostic, never a thrown error", () => {
  let source = "fn f0() : I32 => 1I32;";
  // Each call of minusI32 is a nesting level, and the two fns add up to more than the nesting limit.
  for (let i = 1; i < 3; i++) source += `fn f${i}() : I32 => ${"minusI32(".repeat(1500)}f${i - 1}()${", 1I32)".repeat(1500)};`;

  expect(outcomeOf(interpretAndCompileTuff(guarded(`${source}f2()`)))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TooDeep } });
});

test("a long block of bindings runs in time linear in its length", () => {
  const source = "let a = 1;" + Array.from({ length: 2000 }, (_, i) => `let c${i} = a;`).join("") + "a";
  const started = performance.now();
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value: 1 });
  expect(performance.now() - started).toBeLessThan(2500);
});
