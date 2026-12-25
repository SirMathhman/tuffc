import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { outcomeOf } from "../../../outcome.ts";

const DROP = "let mut c = 0; struct W { f : I32 } fn drop(W.this) => { c = c + 1; }\n";

test.each<[string, number]>([
  ["let mut i = 0; while (true) { i += 1; if (i == 3) break; } i", 3],
  ["let mut i = 0; while (i < 10) { if (i == 4) { break; } i += 1; } i", 4],
  ["let mut s = 0; for (x in [1, 2, 3]) { if (x == 3) break; s += x; } s", 3],
  ["let mut n = 0; for (x in [1, 2]) { while (true) { n += 1; break; } n += 10; } n", 22],
  ["let mut i = 0; while (true) { let x = { if (true) break; 1 }; i = x; } i", 0],
  ["fn f() => { let mut i = 0; while (true) { let v = match (i) { case 2 => { break; 0 }; case _ => 0; }; i += 1; } i }; f()", 2],
  ["let mut i = 0; while (true) { let x = { yield { if (i == 2) break; 1 }; 0 }; i += x; } i", 2],
  [DROP + "while (true) { let w = W { f : 1 }; break; }\nc", 1],
  [DROP + "for (x in [1, 2]) { let w = W { f : x }; if (x == 1) break; }\nc", 1],
  [DROP + "fn g(a : W, b : I32) : I32 => b; while (true) { let w = W { f : 1 }; let n = g(w, { break; 0 }); }\nc", 1],
  ["struct W { f : I32 } let w = W { f : 1 }; let mut n = 0; while (true) { let v = w; n = v.f; break; } n", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, InterpretTuffReason]>([
  ["break; 0", InterpretTuffReason.MalformedExpression],
  ["if (true) { break; } 0", InterpretTuffReason.MalformedExpression],
  ["fn f() : I32 => { break; 0 }; f()", InterpretTuffReason.MalformedExpression],
  ["while (true) { let f = () => { break; 0 }; } 0", InterpretTuffReason.MalformedExpression],
  ["while (true) { while ({ break; true }) { } } 0", InterpretTuffReason.MalformedExpression],
  ["while (true) { break } 0", InterpretTuffReason.MalformedExpression],
  ["let break = 1; 0", InterpretTuffReason.MalformedExpression],
  ["struct W { f : I32 } let w = W { f : 1 }; while (true) { let v = w; break; } w.f", InterpretTuffReason.UseAfterMove],
])("interpretTuff(%p) is refused", (input, reason) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.reason).toBe(reason);
});

const HELD = DROP + "let w = W { f : 1 };\n";

test.each<[string]>([
  [DROP + "while (true) { let v = { if (false) break; W { f : 1 } }; let a = v; let b = v; break; } c"],
  [DROP + "fn g() : I32 => { let v = { if (false) return 1; W { f : 1 } }; let a = v; let b = v; 0 }; g(); c"],
  [HELD + "fn g() => { if (true) { 1; } let v = w; 0 }; g(); g(); c"],
  [HELD + "fn g() => { let n = match (1) { case _ => 0; }; let v = w; n }; g(); g(); c"],
  [HELD + "fn g() => { while (false) { } let v = w; 0 }; g(); g(); c"],
  [HELD + "fn g() => { let n = { if (false) yield 1; 0 }; let v = w; n }; g(); g(); c"],
  [HELD + "fn g() => { while (true) { break; } let v = w; 0 }; g(); g(); c"],
])("a value is not taken twice: %p", (input) => {
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.reason).toBe(InterpretTuffReason.UseAfterMove);
});

test.each<[string]>([
  ["let mut i = 0; let w = W { f : 1 }; while (i < 3) { let n = if (i == 2) { let v = w; break; 0 } else 0; i += 1; } i"],
  ["let mut i = 0; let w = W { f : 1 }; while (i < 3) { let n = match (i) { case 2 => { let v = w; break; 0 }; case _ => 0; }; i += 1; } i"],
])("a branch that breaks keeps its moves to itself: %p", (input) => {
  expect(outcomeOf(interpretAndCompileTuff("struct W { f : I32 } " + input))).toEqual({ ok: true, value: 2 });
});

test("an operand that may not run does not end the path by breaking", () => {
  const input = DROP + "let w = W { f : 1 }; while (true) { let skip = true || { break; true }; let a = w; let b = w; break; } c";
  const result = outcomeOf(interpretAndCompileTuff(input));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.reason).toBe(InterpretTuffReason.UseAfterMove);
});
