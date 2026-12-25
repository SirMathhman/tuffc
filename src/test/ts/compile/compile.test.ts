import { expect, test } from "bun:test";
import { frontEnd } from "../../../main/ts/interpret/front-end.ts";
import { emitProgram } from "../../../main/ts/compile/js/emit.ts";
import type { TypeTable } from "../../../main/ts/core/semantics/state/query.ts";
import { execute } from "../../../main/ts/runtime/run.ts";
import { guarded } from "../guards.ts";
import { outcomeOf } from "../outcome.ts";

/** What the compiled side alone gives: its number, "declined", or the reason it failed with. */
function compiled(source: string, args: readonly string[] = []): bigint | string {
  const types: TypeTable = new Map();
  const tree = outcomeOf(frontEnd(guarded(source), args, undefined, types));
  if (!tree.ok) return tree.error.reason;

  const body = outcomeOf(emitProgram(tree.value, types));
  if (!body.ok) return "declined";

  const program = new Function("$", body.value);
  const outcome = execute("main", (machine) => program(machine), args);
  return outcome.ok ? BigInt(outcome.value) : outcome.reason;
}

test.each<[string, bigint | string]>([
  ["1 + 2 * 3", 7n],
  ["(10 - 4) / 3", 2n],
  ["1U8 + 2", 3n],
  ["'a' < 'b'", 1n],
  ["!(1 == 1) || 2 > 1", 1n],
  // The right side does not run when the left side decides.
  // The divisor is proven non-zero by its refinement, so the right side runs without a failed division.
  ["let d : I32 != 0 = 1I32; false && 1I32 / d == 1I32", 0n],
  ["let d : I32 != 0 = 1I32; true || 1I32 / d == 1I32", 1n],
  ["1 / 0", "division-by-zero"],
  ["255U8 + 1U8", "overflow"],
  ["let x = 1; let y = x + 1; y", 2n],
  ["let mut x = 1; x = x + 4; x", 5n],
  ["let x : U8 = 200; x", 200n],
  ["let x = { let y = 3; timesI32(y, y) }; x", 9n],
  ["let mut x = 0U8; { x = 255U8; } x += 1U8; x", "overflow"],
  // A plain-number let takes the sized type that a later assignment gives it.
  ["let mut x = 250; x = 3U8; x += 253; x", "overflow"],
  ["let x = 1; let x = x + 1; x", 2n],
  ["if (1 < 2) 10 else 20", 10n],
  ["let x : U8 = 1; let y = if (false) 2 else x; y + 255U8", "overflow"],
  ["let mut x = 0; if (true) x = 1; else x = 2; x", 1n],
  ["let mut i = 0; let mut sum = 0; while (i < 4) { sum = sum + i; i = i + 1; } sum", 6n],
  ["if (1) 2 else 3", "type-mismatch"],
  ["fn add(a : I32, b : I32) => plusI32(a, b); add(add(1I32, 2I32), 3I32)", 6n],
  ["let mut total = 0; fn bump(by : I32) => { total = plusI32(total, by); total } bump(2); bump(3); total", 5n],
  ["fn sign(x : I32) : I32 => { if (x < 0I32) { return 0I32; } 1I32 } plusI32(sign(5I32), sign(0I32 - 5I32))", 1n],
  ["fn narrow(x : U8) => x; narrow(300)", "overflow"],
  ["fn wide() : U8 => 200 + 100; wide()", "overflow"],
])("%s compiles to %p", (source, value) => {
  expect(compiled(source)).toBe(value);
});

test.each<[string, string[], bigint | string]>([
  ["if (args.length == 1USize) 1 else 0", ["foo"], 1n],
  ["if (args.length == 0USize) 1 else 0", [], 1n],
  ["fn count() => args.length; if (plusUSize(count(), 1USize) == 3USize) 1 else 0", ["a", "b"], 1n],
  ["let args = 5; args", ["foo"], 5n],
])("%s with args %p compiles to %p", (source, args, value) => {
  expect(compiled(source, args)).toBe(value);
});

test.each<[string, string[], bigint | string]>([
  ["if (args.length > 0USize && args[0].length == 3USize) 1 else 0", ["foo"], 1n],
  ["if (args[0] == \"hi\") 1 else 0", [], "index-out-of-range"],
  [`if ("hi".length == 2USize) 1 else 0`, [], 1n],
  [`if (args.length > 0USize && "hi" == args[0]) 1 else 0`, ["hi"], 1n],
  ["struct P { x : I32 } P { x : 1I32 }.x", [], 1n],
  ["let a = [1, 2]; a[0]", [], 1n],
  ["let mut a = [1, 2, 3]; a[1] = 9; let mut s = 0; for (x in a) { s = s + x; } s", [], 13n],
  ["let mut x = 1; let r = &mut x; *r = 5; x", [], 5n],
  ["struct P { mut x : I32 } let mut p = P { x : 1I32 }; p.x = 4I32; p.x", [], 4n],
  ["fn first(a : &[I32]) => if (a.length > 0USize) a[0] else 0I32; let a = [7I32, 8I32]; first(&a)", [], 7n],
  ["fn find(a : [I32; 3]) : I32 => { for (x in a) { if (x > 1I32) { return x; } } 0I32 } find([1I32, 2I32, 3I32])", [], 2n],
  ["let a = [[1], [2]]; let d : USize != 0 = 1USize; a[5][1 / d]", [], "index-out-of-range"],
  ["let x = 2I32; match (x) { case 1 => 10; case 2 => 20; case _ => 0; }", [], 20n],
  ["let a = [1I32, 2I32]; let [b, c] = a; plusI32(b, c)", [], 3n],
  ["let a = [1I32, 2I32]; if (a is [b, c]) plusI32(b, c) else 0I32", [], 3n],
  ["let x = { let y = 1; if (y > 0) yield y + 4; 0 }; x", [], 5n],
  ["let k = 10I32; let f = (x : I32) => plusI32(x, k); f(1I32)", [], 11n],
  ["namespace N { out fn f() => 1I32; } N::f()", [], 1n],
  ["fn get() : I32 => 100I32; this.get()", [], 100n],
  ["module B { out fn plusI32(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } if (b <= 0I32 && a >= I32::MIN - b) { return a + b; } 0I32 } out let mut n = 0I32; out fn bump(by : I32) : I32 => { n = plusI32(n, by); n } out fn read() => n; this } let { bump, read } = B; bump(1I32); read()", [], 1n],
  ["fn A() => { out fn size() : I32 => 1I32; this } contract P { fn size() : I32; } type A satisfies P; fn f<L : P>(l : &L) : I32 => l.size(); let a = A(); f<A>(&a)", [], 1n],
  ["fn f(a : I32) => { let b = 2I32; plusI32(this.a, this.b) } f(1I32)", [], 3n],
  ["fn A(v : I32) => { fn timesI32(a : I32, b : I32) : I32 => { if (a >= -46340I32 && a <= 46340I32 && b >= -46340I32 && b <= 46340I32) { return a * b; } 0I32 } let w = timesI32(v, 2I32); out fn twice() => w; out fn four() => timesI32(twice(), 2I32); this } A(3I32).four()", [], 12n],
  ["module M { out fn plusI32(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } if (b <= 0I32 && a >= I32::MIN - b) { return a + b; } 0I32 } out let mut x = 1I32; out fn get() => x; out fn inc() : Void => { x = plusI32(x, 1I32); } this } M.inc(); M.get()", [], 2n],
  ["fn A(v : I32) => { out fn get() => v; this } let a = A(4I32); let f = A::get; f(&a)", [], 4n],
  ["struct P { x : I32 } fn get(p : &P) => p.x; let p = P { x : 4I32 }; p.get()", [], 4n],
  ["struct P { x : I32 } fn eq(&P.this, other : &P) : Bool => true; let a = P { x : 1I32 }; let b = P { x : 2I32 }; a == b", [], 1n],
  ["fn id<T>(x : T) : T => x; plusI32(id<I32>(3I32), id(4I32))", [], 7n],
  ["fn z<T : Int, L : USize>(v : T) : USize => { let a = [v; L]; a.length } if (z<I32, 3>(1I32) == 3USize) 1 else 0", [], 1n],
  ["fn f<T : Int>(x : T) : T => { let mut n = 1; n = x; n + 254 } f(1U8)", [], 255n],
  ["fn add(a : I32, b : I32) => plusI32(a, b); let f = add; f(1I32, 2I32)", [], 3n],
  ["fn twice(g : &(I32) => I32, x : I32) => plusI32(g(x), x); let h = (y : I32) => twice((z : I32) => z, plusI32(y, 1I32)); twice(h, 1I32)", [], 5n],
])("%s with args %p compiles to %p", (source, args, value) => {
  expect(compiled(source, args)).toBe(value);
});

test.each<[string, bigint]>([
  ["struct P { x : I32 } fn drop(P.this) => { }; 1", 1n],
  ["let mut n = 0; struct B { x : I32 } fn drop(B.this) => { n += 1; }; { let b = B { x : 1I32 }; } n", 1n],
  ["let mut c = 0; struct W { f : I32 } fn drop(W.this) => { c = c + 1; }; fn g(a : W, b : I32) : I32 => b; fn h() : I32 => { let w = W { f : 1 }; g(w, { return 3; 0 }) }; h(); c", 1n],
])("%s drops as the interpreter does, giving %p", (source, value) => {
  expect(compiled(source)).toBe(value);
});

test("the JavaScript of a recursive program is the same each time it is written from one tree", () => {
  const types: TypeTable = new Map();
  const source = "fn a<T>(x : T, n : I32) : T => if (n > 0I32) b<T>(x, n - 1I32) else x; fn b<T>(x : T, n : I32) : T => a<T>(x, n); fn c(n : I32) : I32 => if (n > 0I32) c(n - 1I32) else 1I32; a<I32>(c(2I32), 3I32)";
  const tree = outcomeOf(frontEnd(source, [], undefined, types));
  if (!tree.ok) throw new Error(tree.error.cause);

  const first = outcomeOf(emitProgram(tree.value, types));
  expect(first.ok).toBe(true);
  expect(outcomeOf(emitProgram(tree.value, types))).toEqual(first);
});
