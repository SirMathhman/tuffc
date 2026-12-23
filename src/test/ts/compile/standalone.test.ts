// The standalone compiler writes plain JavaScript that needs only runtime/. Each program here must give what the interpreter
// gives: the same number, or the same reason of failure.
import { expect, test } from "bun:test";
import { emitProgram } from "../../../main/ts/compile/js/emit.ts";
import { InterpretTuffReason } from "../../../main/ts/core/diagnostics/diagnostic.ts";
import type { TypeTable } from "../../../main/ts/core/semantics/state/query.ts";
import { frontEnd } from "../../../main/ts/interpret/front-end.ts";
import { interpretAndCompileTuff } from "../../../main/ts/interpret/interpret-tuff.ts";
import type { Hosts } from "../../../main/ts/runtime/natives.ts";
import { execute } from "../../../main/ts/runtime/run.ts";
import { guarded } from "../guards.ts";

/** What the standalone code of a program gives: its number, or the reason it fails with. */
function standalone(source: string, hosts: Hosts = {}): number | string {
  const types: TypeTable = new Map();
  const tree = frontEnd(guarded(source), [], undefined, types);
  // A program the checker refuses is never written, so its reason is the answer.
  if (!tree.ok) return tree.error.reason;

  const body = emitProgram(tree.value, types);
  if (body.ok !== true) return "not written";

  const built = new Function("$", body.value);
  const outcome = execute("Main", (machine) => built(machine), [], () => hosts);
  return outcome.ok ? outcome.value : outcome.reason;
}

function interpreted(source: string): number | string {
  const result = interpretAndCompileTuff(guarded(source));
  return result.ok ? result.value : result.error.reason;
}

test.each<[string, number | InterpretTuffReason]>([
  ["1 + 2 * 3 - 8 / 3", 5],
  ["let a = 0 - 7; a / 2", -3],
  ["(0 - 1) * 0", 0],
  ["let mut x = 1U8; x = plusU8(x, 2); x", 3],
  ["9223372036854775807I64 - 1I64 > 0I64", 1],
  ["let mut i = 0; let mut n = 0; while (i < 5) { if (i > 2 && !(i == 4)) { n += i; } else { n += 1; } i += 1; } n", 7],
  ["let v = { if (true) { yield 4U8; } 9 }; v", 4],
  ["fn add(a : I32, b : U8) => a; fn twice(n : I32) : I32 => { if (n < 0I32) { return 0I32; } plusI32(add(n, 1), n) } twice(21)", 42],
  ["let mut n = 0; fn bump() => { n += 1; 0 } bump(); n + bump() + n", 3],
  ["let d : I32 != 0 = 1I32; false || { 1I32 / d == 0I32 }", 0],
  ["let d : I32 != 0 = 1I32; true || { 1I32 / d == 0I32 }", 1],
  ["let x = 250U8; x + 10U8", InterpretTuffReason.Overflow],
  ["300 + 1U8", InterpretTuffReason.Overflow],
  ["9007199254740991 + 1", InterpretTuffReason.TooLarge],
  ["9007199254740993USize", InterpretTuffReason.TooLarge],
  ["let mut x = 1; while (x > 0) { x = 1; } x", InterpretTuffReason.LoopLimit],
  ["let mut n = 0; let mut i = 0; while (i < 1000) { let mut j = 0; while (j < 1000) { j += 1; } i += 1; } n", InterpretTuffReason.LoopLimit],
  ["let mut a = [1, 2, 3]; a[1] = 5; a[0] + a[1] + a[2]", 9],
  ["let x : [U8; 2] = [1, 2]; let mut n = 0U8; for (e in x) { n = plusU8(n, e); } n", 3],
  ["let a = [7U8; 4]; if (a.length == 4USize) a[3] else 0U8", 7],
  ["struct P { mut x : I32, y : I32 } let mut p = P { y : 2, x : 1 }; p.x = plusI32(p.x, 10); minusI32(p.x, p.y)", 9],
  ["copy struct P { mut x : I32 } let p = P { x : 1 }; let mut q = p; q.x = 5; plusI32(p.x, q.x)", 6],
  ["let a = [1, 2]; a[2]", InterpretTuffReason.IndexOutOfRange],
  ["let a = [1]; a[0] = 2; a[0]", InterpretTuffReason.ImmutableAssignment],
  ["let mut a = [[1, 2], [3, 4]]; a[1] = [4, 5, 6]; a[1][2]", InterpretTuffReason.TypeMismatch],
  ["let a = [0; 2000000]; a[0]", InterpretTuffReason.LoopLimit],
  ["let x = 2U8; match (x) { case 1 => 10; case 2 => 20; case _ => 30; }", 20],
  ["let [a, b] = [3, 4]; plusI32(timesI32(a, 10), b)", 34],
  ["struct P { x : I32, y : I32 } match (P { x : 1I32, y : 2I32 }) { case { x, y } => plusI32(x, timesI32(y, 10I32)); }", 21],
  ["let a = [1, 2, 3]; let mut n = 0; if (a is [x, y, z]) { n = x + y + z; } n", 6],
  ["let a = [[1], [2, 3]]; let [b, c] = a; let [d] = c; d", InterpretTuffReason.TypeMismatch],
  ["let mut x = 1; let r = &mut x; *r = 5; x", 5],
  ["fn bump(r : &mut I32) => { *r = plusI32(*r, 1I32); 0 } let mut n = 1I32; bump(&mut n); bump(&mut n); n", 3],
  ["let mut a = [1, 2]; let r = &mut a[1]; *r = 7; a[0] + a[1]", 8],
  ["struct P { x : I32 } let p = P { x : 4 }; let r = &p; let rr = &r; (**rr).x", 4],
  ["let x = 1; let r = &mut x; 0", InterpretTuffReason.ImmutableAssignment],
  ["let mut a = [1]; let r = &mut a; *r = [2]; 0", 0],
  ["I32::MAX - 1I32", 2147483646], ["let x = I8::MIN; x", -128],
  // Reviewer-provided (architectural review of e2c4ec3): a * read of a copy array copies every level, in both backends.
  ["let mut a = [[1]]; let r = &a; let mut b = *r; b[0][0] = 2; a[0][0]", 1],
  ["let mut a = [1]; let r = &a; let mut b = *r; b[0] = 2; a[0] + b[0]", 3],
  ["fn add(a : I32, b : I32) => plusI32(a, b); let f = add; f(2, 3)", 5],
  ["fn one() : I32 => 1; fn apply(g : () => I32) => g(); apply(one)", 1],
  ["args.length == 0USize", 1],
  ["let mut n = 1; let c = (x : I32) : I32 => { n = plusI32(n, 1); x }; plusI32(c(5), c(5)); n", 3],
  ["fn apply(g : (I32) => I32) => g(4); let k = 2I32; apply((x) => timesI32(x, k))", 8],
  ["fn twice(I32.this) => timesI32(I32.this, 2I32); let n = 4I32; n.twice()", 8],
  ["struct P { mut x : I32 } fn set(&mut P.this) => { P.this.x = 5I32; 0 } let mut p = P { x : 1I32 }; p.set(); p.x", 5],
  ["struct B { id : I32 } let mut n = 0; fn drop(B.this) : Void => { n = plusI32(timesI32(n, 10), B.this.id); }; { let a = B { id : 1 }; let b = B { id : 2 }; let c = a; } n", 21],
  ["struct B { id : I32 } let mut n = 0; fn drop(B.this) : Void => { n = plusI32(timesI32(n, 10), B.this.id); }; fn one() : B => B { id : 1 }; fn f() : I32 => { let w = [one(), { return 7I32; one() }][0].id; 0I32 }; f(); n", 1],
  ["struct B { id : I32 } let mut n = 0; fn drop(B.this) : Void => { n = plusI32(timesI32(n, 10), B.this.id); }; fn dropA(b : B) : Void => { n = plusI32(n, 100); }; type A = B drop dropA; { let a : A = B { id : 1 }; let c : B = a; } n", 100],
  ["let x : U8 | Bool = 1U8; let y : U8 | Bool | I32 = x; if (y is U8) plusU8(y, 1U8) else 0U8", 2],
  ["let mut x : U8 | Bool = 1U8; x = true; x is Bool", 1],
  ["struct Some<T> { field : T } struct None<T> {} type Option<T> = Some<T> | None<T>; let v : Option<I32> = Some<I32> { field : 4I32 }; match (v) { case Some<I32> { field } => field; case None<I32> {} => 0I32; }", 4],
  ["let n = 5; let x : U8 | I32 = n; 0", InterpretTuffReason.TypeMismatch],
  ["let mut a = [1, 2, 3, 4]; { let s = &mut a[1..3]; s[0] = 20; } a[1] + a[3]", 24],
  ["let a = [1, 2]; let s = &a[1..]; s[1]", InterpretTuffReason.IndexOutOfRange],
  ["let mut n = 0; for (c in \"abca\") { if (c == 'a') { n += 1; } } if (\"ab\" != \"abc\") n else 0", 2],
  ["fn len(s : &Str) => s.length; if (plusUSize(len(\"hello\"), args.length) == 5USize) 1 else 0", 1],
  ["fn Counter() => { fn plusI32(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } if (b <= 0I32 && a >= I32::MIN - b) { return a + b; } 0I32 } fn timesI32(a : I32, b : I32) : I32 => { if (a >= -46340I32 && a <= 46340I32 && b >= -46340I32 && b <= 46340I32) { return a * b; } 0I32 } let mut n = 1I32; out fn bump() : Void => { n = plusI32(n, 1I32); }; out fn read() => n; out fn twice() => timesI32(read(), 2I32); this } let mut c = Counter(); c.bump(); plusI32(c.twice(), c.read())", 6],
  ["fn P(x : I32) => { out fn get() => x; this } let p = P(4I32); let f = P::get; plusI32(p.get(), f(&p))", 8],
  ["fn Counter() => { fn plusI32(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } if (b <= 0I32 && a >= I32::MIN - b) { return a + b; } 0I32 } let mut n = 0I32; out fn bump() : Void => { n = plusI32(n, 1I32); }; out fn read() => n; this } let mut c = Counter(); c.bump(); c.read()", 1],
  ["namespace N { fn one() => 1; out fn two() => one() + one(); } N::two()", 2],
  ["fn same<T : Int>(v : T) : T => v; fn twice<U : Int>(u : U) : U => same(u) + u; plusU8(twice(20U8), same(2U8))", 42],
  ["let k = 5I32; fn add<T : Int>(v : T) : I32 => k; fn both() => plusI32(plusI32(add(1U8), add(2I64)), add(3U8)); both()", 15],
  ["let mut arr = [1U8, 2U8]; let &[a, b] = arr; let t = plusU8(*a, *b); arr[0] = 9U8; t", 3],
  ["let arr = [1U8, 2U8]; let t = match (arr) { case &[a, b] => plusU8(*a, *b); }; plusU8(arr[0], t)", 4],
  ["fn sum<T : Int, L : USize>(&[T; L].this) : T => { let mut n = 0; for (e in [T; L].this) { n += e; } n }; let a = [1, 2, 3]; a.sum<U8, 3>()", 6],
  ["struct Box<T> { v : T } fn open<T : Int>(b : Box<T>) : T => b.v; let b = Box<I32> { v : 7I32 }; open(b)", 7],
  ["fn outer<T>(x : T) : U8 => { fn inner() : U8 => { let y : T = x; 1U8 }; inner() }; outer<U8>(1U8)", InterpretTuffReason.MalformedExpression],
])("%s gives %p", (source, wanted) => {
  expect(standalone(source)).toBe(wanted);
  expect(interpreted(source)).toBe(wanted);
});

test.each<[string, Hosts, number | InterpretTuffReason]>([
  ["extern fn next() : I32; plusI32(next(), timesI32(next(), 10I32))", { next: () => 2 }, 22],
  ["struct P { x : I32 } extern fn swap(a : [P; 2]) : [P; 2]; swap([P { x : 1I32 }, P { x : 2I32 }])[0].x", { swap: (a) => (Array.isArray(a) ? [...a].reverse() : a) }, 2],
  ["extern fn get() : U8; get()", { get: () => 300 }, InterpretTuffReason.Overflow],
  ["extern fn get() : I32; get()", { get: () => "1" }, InterpretTuffReason.TypeMismatch],
  ["extern fn get() : I32; get()", {}, InterpretTuffReason.HostFailure],
])("%s with hosts gives %p", (source, hosts, wanted) => {
  expect(standalone(source, hosts)).toBe(wanted);
  const result = interpretAndCompileTuff(guarded(source), hosts);
  expect(result.ok ? result.value : result.error.reason).toBe(wanted);
});
