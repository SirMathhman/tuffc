import { expect, test } from "bun:test";
import { frontEnd } from "../../../main/ts/interpret/front-end.ts";
import { emitProgram } from "../../../main/ts/compile/js/emit.ts";
import { InterpretTuffReason } from "../../../main/ts/core/diagnostics/diagnostic.ts";
import { interpretAndCompileTuff } from "../../../main/ts/interpret/interpret-tuff.ts";
import { outcomeOf } from "../outcome.ts";

/** The compiled JavaScript of a program that the checker accepts. */
function compiled(source: string): string {
  const types = new Map();
  const tree = outcomeOf(frontEnd(source, [], undefined, types));
  if (!tree.ok) throw new Error(`the checker refused ${source}`);

  const body = outcomeOf(emitProgram(tree.value, types));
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
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { file: "src/main/ts/core/semantics/checking/check.ts" } });
});

test("the checker refuses a let in a nested fn that names an enclosing type parameter, before any code is compiled", () => {
  const types = new Map();
  const tree = outcomeOf(frontEnd("fn outer<T : Int>(v : T) : I32 => { fn inner(x : I32) : I32 => { let y : T = v; 1I32 } inner(1I32) }; outer(1I32)", [], undefined, types));
  expect(tree).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression, file: "src/main/ts/core/semantics/checking/check.ts" } });
});

// The checker decides every array length before the run, so an assignment writes its value and no length check.
test("the compiled code of an assignment of arrays of known lengths has no length guard", () => {
  const source = "fn set<L : USize>(a : &mut [I32; L], b : &[I32; L]) => { *a = *b; }; let mut x = [1I32, 2I32]; let y = [3I32, 4I32]; set(&mut x, &y); x[0]";
  expect(compiled(source)).not.toContain("sameLengths");
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value: 3 });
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
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch, file: "src/main/ts/core/semantics/checking/check.ts" } });
});

test.each<[string, number]>([
  ["let c = true; let a : [I32; 2] = if (c) [1I32, 2I32] else [3I32, 4I32]; a[0]", 1],
  ["fn f(x : [I32; 2]) : I32 => x[1]; let c = true; let b = if (c) [1I32, 2I32] else [3I32, 4I32]; f(b)", 2],
])("an array of a known length is accepted where a length is fixed, so %s gives %p", (source, value) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value });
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
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value });
});

// An if that proves an index below the length of a slice that is not mut, with the index not mut, lets the compiled code read the
// element without a run-time check.
test("the motivating case reads a slice inside an if that proves the index, with no run-time check", () => {
  const source = "let array = [1, 2, 3]; let slice : &[I32] = &array[..]; let index = 0USize; if (index < slice.length) slice[index] else 0";
  expect(compiled(source)).not.toContain("$.at(");
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value: 1 });
});

test("a parameter slice proven by an if reads with no run-time check", () => {
  const source = "fn f(s : &[I32], index : USize) : I32 => if (index < s.length) s[index] else 0I32; let array = [1I32, 2I32, 3I32]; f(&array[..], 1USize)";
  expect(compiled(source)).not.toContain("$.at(");
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value: 2 });
});

// A slice has no length in its type, so each access is proven by a test of its length, by the length seen at its let, or by an if on
// the index. The compiled code then has no run-time check.
const A = "let array = [1I32, 2I32, 3I32];";
const PARAM = "let i = 0USize; let array = [1I32, 2I32, 3I32];";

test.each<[string, number]>([
  [`${A} fn f(s : &[I32]) : I32 => if (s.length > 0USize) s[0] else 0I32; f(&array)`, 1],
  [`${A} fn f(s : &[I32]) : I32 => if (0USize < s.length) s[0] else 0I32; f(&array)`, 1],
  [`${A} fn f(s : &[I32]) : I32 => if (s.length >= 2USize) s[1] else 0I32; f(&array)`, 2],
  [`${A} fn f(s : &[I32]) : I32 => if (s.length == 3USize) s[2] else 0I32; f(&array)`, 3],
  [`${A} fn f(s : &[I32]) : I32 => if (s.length != 0USize) s[0] else 0I32; f(&array)`, 1],
  [`${A} fn f(s : &[I32]) : I32 => { if (s.length < 2USize) { return 0I32; } s[1] } f(&array)`, 2],
  [`${A} fn f(s : &[I32]) : I32 => if (s.length >= 1USize) { let t = &s[1..]; if (t.length > 0USize) t[0] else 0I32 } else 0I32; f(&array)`, 2],
  [`${A} fn f(s : &[I32], i : USize < 2) : I32 => if (s.length > 1USize) s[i] else 0I32; f(&array, 1USize)`, 2],
  [`${A} let s = &array[1..]; let r = s; r[1]`, 3],
  [`${A} let s : &[I32] = &array; s[2]`, 3],
  [`let g = [[1I32, 2I32]]; let s = &g[0][1..]; s[0]`, 2],
])("a slice access proven before the run gives its element: %p", (source, value) => {
  expect(compiled(source)).not.toContain("$.at(");
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value });
});

test.each<[string]>([
  [`${A} fn f(s : &[I32]) : I32 => s[0]; f(&array)`],
  [`${A} fn f(s : &[I32]) : &[I32] => &s[1..]; f(&array); 0`],
  [`${A} let mut s : &[I32] = &array; let i = 0USize; if (i < s.length) s[i] else 0I32`],
  [`${A} let mut s : &[I32] = &array; if (s.length > 0USize) s[0] else 0I32`],
  [`${PARAM} let s : &[I32] = &array; let mut j = 0USize; if (j < s.length) s[j] else 0I32`],
  [`${PARAM} let s : &[I32] = &array; if (i < s.length) 0I32 else s[i]`],
  // A let in the branch rebinds the slice name, so what was known of the outer slice does not hold for it.
  [`${PARAM} let s : &[I32] = &array; if (i < s.length) { let s : &[I32] = &array[0..0]; s[i] } else 0I32`],
  // A write through a reference to a reference can put a shorter slice where the tested one was.
  [`fn f(s : &mut &[I32], t : &[I32]) : I32 => if (s.length > 0USize) { *s = t; s[0] } else 0I32; 0`],
  [`fn f(s : &mut &[I32], t : &[I32], i : USize) : I32 => if (i < s.length) { *s = t; s[i] } else 0I32; 0`],
])("a slice access that is not proven is refused before the run: %p", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.IndexOutOfRange, cause: expect.stringContaining("not proven") } });
});

const MAX_SAFE = "9007199254740991";

// The checker picks the member of a union that takes a plain number from the range of the number, so the compiled code does not.
test.each<[string]>([
  ["let n = 300; let x : U8 | U16 = n; x is U16"],
  ["let n = 100 * 3; let x : U8 | U16 = n; x is U16"],
  ["let n = 600 / 2; let x : U8 | U16 = n; x is U16"],
  ["let x : U8 | Bool = { let a = 1; a }; x is U8"],
  ["let x : U8 | Bool = match (1) { case 1 => 1; case _ => 2; }; x is U8"],
  ["let mut n = 1; let x : I64 | Bool = n; x is I64"],
  ["fn f(x : U8 | Bool) => x is U8; f(1)"],
])("a plain number with one member to take it goes to the union with no run-time choice: %p", (source) => {
  expect(compiled(source)).not.toContain("$.member(");
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value: 1 });
});

test.each<[string]>([
  ["let mut n = 1; let x : U8 | Bool = n; 0"],
  ["let c = true; let x : U8 | U16 = if (c) 1 else 300; 0"],
  ["let x : U8 | Bool = { if (true) yield 1; 2 }; 0"],
  ["let mut n = 1; fn f(x : U8 | Bool) => x is U8; f(n)"],
  ["let mut n = 1; let f = (x : U8 | Bool) => x is U8; f(n)"],
  ["let mut n = 1; fn f() : U8 | Bool => n; 0"],
  ["let mut n = 1; fn f() : U8 | Bool => { if (true) { return n; } true } 0"],
  ["struct S { v : U8 | Bool } let mut n = 1; S { v : n }; 0"],
  ["struct S { mut v : U8 | Bool } let mut n = 1; let mut s = S { v : true }; s.v = n; 0"],
  ["let mut n = 1; let a : [U8 | Bool; 1] = [n]; 0"],
  ["let mut n = 1; let mut a : [U8 | Bool; 1] = [true]; a[0] = n; 0"],
  ["let mut n = 1; let mut x : U8 | Bool = true; x = n; 0"],
  ["let mut x : U8 | U16 = 1U8; x = 1; 0"],
])("a plain number with no known member is refused before the run: %p", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch } });
});

test.each<[string]>([
  [`${MAX_SAFE} + 1`],
  [`let a = ${MAX_SAFE}; let b = a + 1; 0`],
  [`if (false) { let y = ${MAX_SAFE} * 2; } 0`],
])("plain arithmetic known to leave the safe integer range is refused before the run: %p", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TooLarge, cause: expect.stringContaining("a plain ") } });
});

test.each<[string, number]>([
  ["let a = 2; a * 3 + 4", 10],
  ["let a = 7; let b = a / 2; b - a", -4],
  ["let a = 0; a * (0 - 1)", 0],
])("plain arithmetic proven in range is written with no run-time check: %p", (source, value) => {
  expect(compiled(source)).not.toContain("$.safe(");
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value });
});

// The value of a mut name is not known, so the run still checks it.
test.each<[string]>([
  [`let mut n = ${MAX_SAFE}; n + 1`],
  [`let a = ${MAX_SAFE}; let mut n = 1; a + n`],
  [`let n = 5; { let mut n = ${MAX_SAFE}; n + n }`],
  ["let a = 9007199254740993; a - a"],
])("plain arithmetic not proven in range keeps its run-time check: %p", (source) => {
  expect(compiled(source)).toContain("$.safe(");
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TooLarge } });
});

test("a struct-fn with an out fn inside a value block is not taken for deep nesting", () => {
  expect(outcomeOf(interpretAndCompileTuff("let x = { fn P() => { out fn me(&this) => 1; this } 1 }; x"))).toEqual({ ok: true, value: 1 });
});

test.each<string>([
  "let a = 300; let r = a - 100U8; 0",
  "let a = -1; let r = a + 5U8; 0",
])("a plain number outside a sized type proves nothing of arithmetic in that type, so %s is refused", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.Overflow, file: "src/main/ts/core/semantics/checking/check.ts" } });
});

test("a closure whose declared union result has no single member for its plain number is refused by the checker", () => {
  expect(outcomeOf(interpretAndCompileTuff("let n = 5; let f = () : U8 | U16 => n; 1"))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch, file: "src/main/ts/core/semantics/checking/check.ts" } });
});

test.each<string>([
  "let arr = [1, 1000]; let b : [U8 | U16; 2] = arr; 1",
  "let n = 1; let b : [U8 | U16; 2] = [n; 2]; 1",
  "fn f(a : [U8 | U16; 2]) => 1; let arr = [1, 1000]; f(arr)",
  "struct S { a : [U8 | U16; 2] } let arr = [1, 1000]; S { a : arr }; 1",
  "fn g(h : () => U8 | U16) => 1; g(() => 5)",
  "let mut y : [U8 | U16; 1] = [1U8]; y[0] = 5; 0",
])("plain numbers that the compiled code cannot make members of a union are refused by the checker: %p", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch, file: "src/main/ts/core/semantics/checking/check.ts" } });
});

test.each<string>([
  "let mut x : U8 | Bool = true; x = 1; x is U8",
  "let mut a : [U8 | Bool; 1] = [true]; a[0] = 1; let e = a[0]; e is U8",
])("a plain number with one member to take it is assigned into a union: %p", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value: 1 });
});
