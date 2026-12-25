import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import { outOfRange } from "../../../../main/ts/core/semantics/arrays/evaluate-array.ts";
import { emitProgram } from "../../../../main/ts/compile/js/emit.ts";
import { frontEnd } from "../../../../main/ts/interpret/front-end.ts";
import type { TypeTable } from "../../../../main/ts/core/semantics/state/query.ts";
import { outcomeOf } from "../../outcome.ts";

const IN_IF = "let a = [1I32, 2I32, 3I32]; let i = 2USize; if (i < a.length) {";

test.each<[string]>([
  [`${IN_IF} let a = [1I32]; a[i] } else { 0I32 }`],
  ["let a = [[1I32]]; let i = 2USize; if (i < a.length) { let [a] = [[1I32]]; a[i] } else { 0I32 }"],
  [`${IN_IF} let g = (a : [I32; 1]) => a[i]; g([1I32]) } else { 0I32 }`],
  [`${IN_IF} for (a in [[1I32]]) { a[i]; } 0I32 } else { 0I32 }`],
  ["let a = [1I32, 2I32, 3I32]; let mut i = 2USize; if (i < a.length) { a[i] } else { 0I32 }"],
  [`${IN_IF} let s = &a[i..3]; 0I32 } else { 0I32 }`],
  ["let a = [1I32, 2I32, 3I32]; a[3]"],
  ["let mut a = [1I32, 2I32, 3I32]; a[7] = 1I32; 0I32"],
])("an index %p that is not proven is refused before the run", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.IndexOutOfRange, cause: expect.stringContaining("not proven") },
  });
});

test.each<[string, number]>([
  [`${IN_IF} a[i] } else { 0I32 }`, 3],
  ["let a = [1I32, 2I32, 3I32]; let i = 2USize; if (i >= a.length) { 0I32 } else { a[i] }", 3],
  ["fn g(a : [I32; 3], i : USize) : I32 => { if (i >= a.length) { return 0I32; } a[i] } g([1I32, 2I32, 3I32], 2USize)", 3],
  ["fn g(a : [I32; 3], i : USize) : I32 => { if (i >= a.length) { return 0I32; } a[i] } g([1I32, 2I32, 3I32], 3USize)", 0],
])("an index proven by its check runs: %p", (source, value) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value: value });
});

test("a proven array index is written without a run-time check", () => {
  const types: TypeTable = new Map();
  const tree = outcomeOf(frontEnd("let a = [1I32, 2I32, 3I32]; let i = 2USize; if (i < a.length) { a[i] } else { a[2] }", [], undefined, types));
  expect(tree.ok).toBe(true);
  const body = tree.ok ? outcomeOf(emitProgram(tree.value, types)) : undefined;
  expect(body).toMatchObject({ ok: true });
  expect(JSON.stringify(body)).not.toContain("$.index");
});

test.each<[string]>([
  ["let a = [1I32, 2I32, 3I32]; a[-1]"],
  ["let mut a = [1I32, 2I32, 3I32]; a[-1] = 5I32; a[0]"],
  ["let a = [1I32, 2I32, 3I32]; let s = &a[1..]; s[-1]"],
  ["let mut a = [1I32, 2I32, 3I32]; { let s = &mut a[1..]; s[-1] = 99I32; } a[0]"],
  ["let a = [1I32, 2I32, 3I32]; let s = &a[1..]; let t = &s[-1..]; 0I32"],
  ["let a = [1I32, 2I32, 3I32]; let t = &a[..-1]; 0I32"],
  ["let a = [1I32, 2I32, 3I32]; let s = &a[..]; if (s.length > 0USize) s[-1] else 0I32"],
])("a negative index or range end is refused before the run: %p", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.IndexOutOfRange, cause: expect.stringContaining("is negative") } });
});

test("a proven slice index is written as an offset from the start of the slice", () => {
  const types: TypeTable = new Map();
  const tree = outcomeOf(frontEnd("let a = [1I32, 2I32, 3I32]; let s = &a[1..]; s[1]", [], undefined, types));
  expect(tree.ok).toBe(true);
  const body = tree.ok ? outcomeOf(emitProgram(tree.value, types)) : undefined;
  expect(body).toMatchObject({ ok: true });
  expect(JSON.stringify(body)).toContain(".s + ");
  expect(JSON.stringify(body)).not.toContain("$.at(");
});

test("the evaluator reports an index outside its array or slice as a fault of tuffc", () => {
  expect(outOfRange("a[3]", 3n, 3)).toMatchObject({ reason: InterpretTuffReason.InternalError, fix: expect.stringContaining("bug in tuffc") });
});

