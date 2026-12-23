import { expect, test } from "bun:test";
import { frontEnd } from "../../../main/ts/interpret/front-end.ts";
import { emitProgram } from "../../../main/ts/compile/js/emit.ts";
import { InterpretTuffReason } from "../../../main/ts/core/diagnostics/diagnostic.ts";
import { interpretAndCompileTuff } from "../../../main/ts/interpret/interpret-tuff.ts";

/** The compiled JavaScript of a program that the checker accepts. */
function compiled(source: string): string {
  const types = new Map();
  const tree = frontEnd(source, [], undefined, types);
  if (!tree.ok) throw new Error(`the checker refused ${source}`);

  const body = emitProgram(tree.value, types);
  if (!body.ok) throw new Error(`the compiler refused ${source}`);

  return body.value;
}

// A match whose cases cover every value, and an array let of a known length, cannot fall through, so no guard is written.
test("the compiled code of a match that covers every value has no fall-through guard", () => {
  expect(compiled("fn f(v : I32) : I32 => { match (v) { case 1 => 1I32; case _ => 2I32; } }; f(1I32)")).not.toContain("$.unmatched()");
});

test("the compiled code of an array let of a known length has no guard", () => {
  expect(compiled("let [u, v, w] = [1I32, 2I32, 3I32]; u")).not.toContain("$.unmatched()");
});

// A match that does not cover its values, or a let pattern that cannot take its value, is refused by the checker, so the
// compiled code has no run-time match failure to write for it.
test.each<string>([
  "fn f(v : I32) : I32 => { match (v) { case 1 => 1I32; case 2 => 2I32; } }; f(1I32)",
  "fn f(v : I32) : I32 => { match (v) { case 1 => 1I32; } }; f(1I32)",
  "fn f(v : I32) : I32 => { match (v) { case 1 => 1I32; case 1 => 2I32; } }; f(1I32)",
  "fn f(v : Bool) : I32 => { match (v) { case true => 1I32; } }; f(true)",
  "fn f(v : Bool) : I32 => { match (v) { case false => 1I32; } }; f(true)",
  "fn f(v : Bool | I32) : I32 => { match (v) { case true => 1I32; } }; f(true)",
  "struct P { x : I32, y : I32 } fn f(p : P) : I32 => { let { x, z } = p; x }; f(P { x : 1I32, y : 2I32 })",
  "fn f(s : [I32; 3]) : I32 => { let [u, v] = s; u }; f([1I32, 2I32, 3I32])",
  "fn f(v : I32) : I32 => { let [u, w] = v; u }; f(1I32)",
])("the checker refuses a match or a let pattern that does not cover its value, so %s is refused before the run", (source) => {
  expect(interpretAndCompileTuff(source)).toMatchObject({ ok: false, error: { file: "src/main/ts/core/semantics/checking/check.ts" } });
});

test("the checker refuses a let in a nested fn that names an enclosing type parameter, before any code is compiled", () => {
  const types = new Map();
  const tree = frontEnd("fn outer<T : Int>(v : T) : I32 => { fn inner(x : I32) : I32 => { let y : T = v; 1I32 } inner(1I32) }; outer(1I32)", [], undefined, types);
  expect(tree).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression, file: "src/main/ts/core/semantics/checking/check.ts" } });
});

// The checker decides every array length before the run, so an assignment writes its value and no length check.
test("the compiled code of an assignment of arrays of known lengths has no length guard", () => {
  const source = "fn set<L : USize>(a : &mut [I32; L], b : &[I32; L]) => { *a = *b; }; let mut x = [1I32, 2I32]; let y = [3I32, 4I32]; set(&mut x, &y); x[0]";
  expect(compiled(source)).not.toContain("sameLengths");
  expect(interpretAndCompileTuff(source)).toEqual({ ok: true, value: 3 });
});

test("the compiled code of a match or a let of a pattern has no run-time match guard", () => {
  const source = "fn f(v : I32) : I32 => { match (v) { case 1 => 1I32; case _ => 2I32; } }; let [u, w] = [1I32, 2I32]; f(u)";
  expect(compiled(source)).not.toContain("unmatched");
});

