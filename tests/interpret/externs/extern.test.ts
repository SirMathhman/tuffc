import { expect, test } from "bun:test";
import { interpretTuff } from "../../../src/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../src/diagnostics/diagnostic.ts";
import { ok } from "../../../src/diagnostics/result.ts";
import type { HostFns } from "../../../src/interpret/semantics/scope.ts";

test.each<[string, HostFns, number]>([
  ["extern fn get() : I32;\nget()", { get: () => 100 }, 100],
  ["extern fn add(a : I32, b : I32) : I32;\nadd(2I32, 3I32)", { add: (a, b) => Number(a) + Number(b) }, 5],
  ["extern fn get() : I32;\nget() + get()", { get: () => 7 }, 14],
  ["extern fn ok() : Bool;\nif (ok()) 1 else 0", { ok: () => true }, 1],
  ["extern fn log() : Void;\nlog();\n1", { log: () => undefined }, 1],
  ["extern fn arr() : [I32; 3];\narr()[1]", { arr: () => [1, 2, 3] }, 2],
  ["struct P { x : I32, y : I32 } extern fn mk() : P;\nmk().y", { mk: () => ({ x: 1, y: 9 }) }, 9],
  ["extern fn sum(a : [I32; 2]) : I32;\nlet a = [4I32, 5I32]; sum(a)", { sum: (xs) => (Array.isArray(xs) ? Number(xs[0]) + Number(xs[1]) : 0) }, 9],
])("interpretTuff(%p) with host functions returns %p", (input, hosts, expected) => {
  expect(interpretTuff(input, hosts)).toEqual(ok(expected));
});

test.each<[string, HostFns, InterpretTuffReason, string]>([
  ["extern fn get() : I32;\nget()", {}, InterpretTuffReason.HostFailure, "no host function is registered for the extern fn \"get\""],
  ["extern fn get() : I32;\nget()", { get: () => { throw new Error("boom"); } }, InterpretTuffReason.HostFailure, "threw: boom"],
  ["extern fn get() : I32;\nget()", { get: () => "x" }, InterpretTuffReason.TypeMismatch, "where a whole number is required"],
  ["extern fn arr() : [I32; 3];\narr()[0]", { arr: () => [1, 2] }, InterpretTuffReason.TypeMismatch, "where an array of 3 is required"],
  ["extern fn get() : U8;\nget()", { get: () => 300 }, InterpretTuffReason.Overflow, ""],
])("interpretTuff(%p) with bad host %p fails with %p", (input, hosts, reason, cause) => {
  const result = interpretTuff(input, hosts);
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});

test.each<[string, InterpretTuffReason, string]>([
  ["extern fn get(x : &I32) : I32;\n1", InterpretTuffReason.MalformedExpression, "a type that a host cannot pass"],
  ["extern fn get() : I32\n1", InterpretTuffReason.MalformedExpression, "where \";\" is required after an extern fn"],
  ["extern get() : I32;\n1", InterpretTuffReason.MalformedExpression, "found \"g\" at index 7"],
])("interpretTuff(%p) fails to parse with %p", (input, reason, cause) => {
  const result = interpretTuff(input, {});
  expect(result).toMatchObject({ ok: false, error: { reason } });
  if (!result.ok) expect(result.error.cause).toContain(cause);
});
