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

// An annotated let or a call argument with a fixed length takes an array only when its length is known, since the lenient rule
// would otherwise accept a value of any length.
test.each<string>([
  "let c = true; let a : [I32; 1] = if (c) [1I32] else [1I32, 2I32]; a[0]",
  "let c = true; let b = if (c) [1I32] else [1I32, 2I32]; let a : [I32; 1] = b; a[0]",
  "fn f(x : [I32; 1]) : I32 => x[0]; let c = true; let b = if (c) [1I32] else [1I32, 2I32]; f(b)",
  "fn f(x : &[I32; 1]) : I32 => x[0]; let c = true; let b = if (c) [1I32] else [1I32, 2I32]; f(&b)",
])("a value whose array length the checker cannot see is refused where a length is fixed, so %s is refused", (source) => {
  expect(interpretAndCompileTuff(source)).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch, file: "src/main/ts/core/semantics/checking/check.ts" } });
});

test.each<[string, number]>([
  ["let c = true; let a : [I32; 2] = if (c) [1I32, 2I32] else [3I32, 4I32]; a[0]", 1],
  ["fn f(x : [I32; 2]) : I32 => x[1]; let c = true; let b = if (c) [1I32, 2I32] else [3I32, 4I32]; f(b)", 2],
])("an array of a known length is accepted where a length is fixed, so %s gives %p", (source, value) => {
  expect(interpretAndCompileTuff(source)).toEqual({ ok: true, value });
});

// A match over a union of generic structs, in an instance of the generic fn, takes the arm that holds the value. The compiled
// code has no fall through, so a value no arm takes would come out as undefined rather than a result.
const OPTION = `struct Some<T> {
  field : T
}

struct None<T> {
}

type Option<T> = Some<T> | None<T>;

fn orElse<T>(Option<T>.this, other : T) : T => {
  match (Option<T>.this) {
    case Some<T> { field } => field;
    case None<T> => other;
  }
}

fn getSomeValue() : Option<I32> => Some<I32> {
  field : 1
};
`;

test.each<[string, number]>([
  [`${OPTION} getSomeValue().orElse(0)`, 1],
  [`${OPTION} fn getNone() : Option<I32> => None<I32>; getNone().orElse(7)`, 7],
])("a match over generic union instances takes the arm that holds the value, so %s gives %p", (source, value) => {
  expect(interpretAndCompileTuff(source)).toEqual({ ok: true, value });
});

// An if that proves an index below the length of a slice that is not mut, with the index not mut, lets the compiled code read the
// element without a run-time check. Otherwise the slice keeps its check.
test("the motivating case reads a slice inside an if that proves the index, with no run-time check", () => {
  const source = "let array = [1, 2, 3]; let slice : &[I32] = &array[..]; let index = 0USize; if (index < slice.length) slice[index] else 0";
  expect(compiled(source)).not.toContain("$.at(");
  expect(interpretAndCompileTuff(source)).toEqual({ ok: true, value: 1 });
});

test("a parameter slice proven by an if reads with no run-time check", () => {
  const source = "fn f(s : &[I32], index : USize) : I32 => if (index < s.length) s[index] else 0I32; let array = [1I32, 2I32, 3I32]; f(&array[..], 1USize)";
  expect(compiled(source)).not.toContain("$.at(");
  expect(interpretAndCompileTuff(source)).toEqual({ ok: true, value: 2 });
});

test("a slice that is mut, or an index that is mut, keeps its run-time check", () => {
  expect(compiled("let array = [1I32, 2I32, 3I32]; let mut slice : &[I32] = &array[..]; let index = 0USize; if (index < slice.length) slice[index] else 0I32")).toContain("$.at(");
  expect(compiled("let array = [1I32, 2I32, 3I32]; let slice : &[I32] = &array[..]; let mut index = 0USize; if (index < slice.length) slice[index] else 0I32")).toContain("$.at(");
});

// The slice is reassigned to a shorter one inside the branch, so the proof does not hold and the run reports the index.
test("a mut slice reassigned in the branch fails at run time instead of reading past its end", () => {
  const source = "let array = [1I32, 2I32, 3I32]; let mut s : &[I32] = &array[..]; let index = 2USize; if (index < s.length) { s = &array[0..1]; s[index] } else 0I32";
  expect(interpretAndCompileTuff(source)).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.IndexOutOfRange } });
});

// A let in the branch rebinds the slice name to a shorter slice, so the outer proof must not skip the check on its element.
test("a shadowing let in the branch keeps the run-time check on the index", () => {
  const source = "let array = [1I32, 2I32, 3I32]; let s : &[I32] = &array[..]; let index = 2USize; if (index < s.length) { let s : &[I32] = &array[0..1]; s[index] } else 0I32";
  expect(compiled(source)).toContain("$.at(");
  expect(interpretAndCompileTuff(source)).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.IndexOutOfRange } });
});

test("a mut index with a slice proof keeps its run-time check", () => {
  const source = "let array = [1I32, 2I32, 3I32]; let s : &[I32] = &array[..]; let mut i = 0USize; if (i < s.length) s[i] else 0I32";
  expect(compiled(source)).toContain("$.at(");
  expect(interpretAndCompileTuff(source)).toEqual({ ok: true, value: 1 });
});

test("the else branch of a slice proof keeps its run-time check", () => {
  const source = "let array = [1I32, 2I32, 3I32]; let s : &[I32] = &array[..]; let i = 0USize; if (i < s.length) 0I32 else s[i]";
  expect(compiled(source)).toContain("$.at(");
  expect(interpretAndCompileTuff(source)).toEqual({ ok: true, value: 0 });
});

