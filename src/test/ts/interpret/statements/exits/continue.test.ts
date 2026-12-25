import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { outcomeOf } from "../../../outcome.ts";

const DROP = "let mut c = 0; struct W { f : I32 } fn drop(W.this) => { c = c + 1; }\n";

test.each<[string, number]>([
  ["let mut i = 0; let mut s = 0; while (i < 4) { i += 1; if (i == 2) continue; s += i; } s", 8],
  ["let mut s = 0; for (x in [1, 2, 3]) { if (x == 2) { continue; } s += x; } s", 4],
  ["let mut s = 0; for (x in [1, 2]) { let mut i = 0; while (i < 3) { i += 1; continue; } s += i; } s", 6],
  ["let mut i = 0; while (i < 3) { i += 1; continue; } i", 3],
  ["let mut i = 0; let mut s = 0; while (i < 3) { let x = { i += 1; if (i == 2) continue; i }; s += x; } s", 4],
  [DROP + "for (x in [1, 2, 3]) { let w = W { f : x }; if (x == 2) continue; }\nc", 3],
  ["struct W { f : I32 } let mut i = 0; let mut n = 0; while (i < 3) { i += 1; let w = W { f : 1 }; if (i == 2) { let v = w; continue; } n += 1; } n", 2],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  ["continue; 0", InterpretTuffReason.MalformedExpression],
  ["while (true) { let f = () => { continue; 0 }; } 0", InterpretTuffReason.MalformedExpression],
  ["while (true) { continue } 0", InterpretTuffReason.MalformedExpression],
  ["let continue = 1; 0", InterpretTuffReason.MalformedExpression],
  ["struct W { f : I32 } let w = W { f : 1 }; let mut i = 0; while (i < 3) { i += 1; let v = w; continue; } i", InterpretTuffReason.UseAfterMove],
  ["struct W { f : I32 } let w = W { f : 1 }; for (x in [1, 2]) { if (x == 1) { let v = w; continue; } } 0", InterpretTuffReason.UseAfterMove],
])("interpretTuff(%p) is refused", (input, reason) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.reason).toBe(reason);
});
