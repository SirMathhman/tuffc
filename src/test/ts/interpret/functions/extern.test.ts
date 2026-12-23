import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import type { HostFns } from "../../../../main/ts/core/semantics/state/scope.ts";
import { guarded } from "../../guards.ts";

test.each<[string, HostFns, number]>([
  ["extern fn get() : I32;\nget()", { get: () => 100 }, 100],
  ["extern fn add(a : I32, b : I32) : I32;\nadd(2I32, 3I32)", { add: (a, b) => Number(a) + Number(b) }, 5],
  ["extern fn get() : I32;\nplusI32(get(), get())", { get: () => 7 }, 14],
  ["extern fn ok() : Bool;\nif (ok()) 1 else 0", { ok: () => true }, 1],
  ["extern fn log() : Void;\nlog();\n1", { log: () => undefined }, 1],
  ["extern fn arr() : [I32; 3];\narr()[1]", { arr: () => [1, 2, 3] }, 2],
  ["struct P { x : I32, y : I32 } extern fn mk() : P;\nmk().y", { mk: () => ({ x: 1, y: 9 }) }, 9],
  ["extern fn sum(a : [I32; 2]) : I32;\nlet a = [4I32, 5I32]; sum(a)", { sum: (xs) => (Array.isArray(xs) ? Number(xs[0]) + Number(xs[1]) : 0) }, 9],
])("interpretTuff(%p) with host functions returns %p", (input, hosts, expected) => {
  expect(interpretAndCompileTuff(guarded(input), hosts)).toEqual(ok(expected));
});

test.each<[string, HostFns, InterpretTuffReason, string]>([
  ["extern fn get() : I32;\nget()", {}, InterpretTuffReason.HostFailure, "no host function is registered for the extern fn \"get\""],
  ["extern fn get() : I32;\nget()", { get: () => { throw new Error("boom"); } }, InterpretTuffReason.HostFailure, "threw: boom"],
  ["extern fn get() : I32;\nget()", { get: () => "x" }, InterpretTuffReason.TypeMismatch, "where a whole number is required"],
  ["extern fn arr() : [I32; 3];\narr()[0]", { arr: () => [1, 2] }, InterpretTuffReason.TypeMismatch, "where an array of 3 is required"],
  ["extern fn get() : U8;\nget()", { get: () => 300 }, InterpretTuffReason.Overflow, ""],
])("interpretTuff(%p) with bad host %p fails with %p", (input, hosts, reason, cause) => {
  const result = interpretAndCompileTuff(guarded(input), hosts);
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test.each<[string, InterpretTuffReason, string]>([
  ["extern fn get(x : &I32) : I32;\n1", InterpretTuffReason.MalformedExpression, "a type that a host cannot pass"],
  ["extern fn get() : I32\n1", InterpretTuffReason.MalformedExpression, "where \";\" is required after an extern fn"],
  ["extern get() : I32;\n1", InterpretTuffReason.MalformedExpression, "found \"g\" at index 7"],
  ["struct P { x : &I32 } extern fn mk() : P; 1", InterpretTuffReason.MalformedExpression, "a type that a host cannot pass"],
  ["struct P { x : () => I32 } extern fn f(p : [P; 1]) : I32; 1", InterpretTuffReason.MalformedExpression, "a type that a host cannot pass"],
  ["fn P(x : I32) => { this } extern fn mk() : P; 1", InterpretTuffReason.MalformedExpression, "a type that a host cannot pass"],
  ["fn P<T>(x : T) => { this } extern fn mk() : P<I32>; 1", InterpretTuffReason.MalformedExpression, "a type that a host cannot pass"],
  ["extern fn get(out x : I32) : I32; 1", InterpretTuffReason.MalformedExpression, "\"out\" is written before a parameter"],
  ["module N { extern fn get() : I32; } 1", InterpretTuffReason.MalformedExpression, "is written in a module"],
  ["module N { out let a = 1; } extern fn N() : I32; 1", InterpretTuffReason.MalformedExpression, "is named as a module"],
])("interpretTuff(%p) fails to parse with %p", (input, reason, cause) => {
  const result = interpretAndCompileTuff(guarded(input), {});
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

const GET = "extern fn get() : I32;\nget()";
const PAIR = "struct P { x : I32 } extern fn mk() : P;\nmk().x";

test.each<[string, HostFns, number]>([
  ["extern fn dbl(I32.this) : I32;\n2I32.dbl()", { dbl: (x) => Number(x) * 2 }, 4],
  [GET, { get: () => 5n }, 5],
  [PAIR, { mk: () => ({ x: 1, y: 2 }) }, 1],
  [PAIR, { mk: (): unknown => Object.create({ get x(): number { return 3; } }) }, 3],
])("interpretTuff(%p) accepts the host result of %p as %p", (input, hosts, expected) => {
  expect(interpretAndCompileTuff(guarded(input), hosts)).toEqual(ok(expected));
});

const thrown = (value: unknown): HostFns => ({ get: () => { throw value; } });

test.each<[string, HostFns, InterpretTuffReason, string]>([
  ["extern fn toString() : I32;\ntoString()", {}, InterpretTuffReason.HostFailure, "no host function is registered"],
  [GET, thrown(Object.create(null)), InterpretTuffReason.HostFailure, "threw: a value with no text"],
  [GET, thrown(new Error("x".repeat(100))), InterpretTuffReason.HostFailure, `threw: ${"x".repeat(16)}...`],
  [PAIR, { mk: () => ({ get x(): number { throw new Error("boom"); } }) }, InterpretTuffReason.HostFailure, "threw: boom"],
  [GET, { get: () => 2 ** 53 + 2 }, InterpretTuffReason.TypeMismatch, "returned an unsafe integer"],
  [GET, { get: () => null }, InterpretTuffReason.TypeMismatch, "returned null"],
  [GET, { get: () => Promise.reject(new Error("no")) }, InterpretTuffReason.TypeMismatch, "returned a Promise"],
  [PAIR, { mk: () => ({}) }, InterpretTuffReason.TypeMismatch, "returned undefined for the field \"x\""],
  [PAIR, { mk: () => [1] }, InterpretTuffReason.TypeMismatch, "where an object of the struct's fields is required"],
  ["extern fn a() : [I32; 2];\na()[0]", { a: () => new Array(2) }, InterpretTuffReason.TypeMismatch, "for element 0"],
  ["extern fn a() : [I32; 2000000];\nlet x = a(); 1", { a: () => new Array(2000000).fill(1) }, InterpretTuffReason.LoopLimit, "statements and calls"],
  ["extern fn f(x : I64) : I32;\nf(9007199254740993I64)", { f: () => 0 }, InterpretTuffReason.TooLarge, "is given 9007199254740993"],
])("interpretTuff(%p) with host %p fails with %p", (input, hosts, reason, cause) => {
  const result = interpretAndCompileTuff(guarded(input), hosts);
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});
