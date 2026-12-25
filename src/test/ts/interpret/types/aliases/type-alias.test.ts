import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

const POINT = "struct P { x : I32 } ";

test.each<[string, number]>([
  ["type Byte = U8; let x: Byte = 5U8; x", 5],
  ["type Byte = U8; let x = 5U8; x is Byte", 1],
  ["type Pair = [I32; 2]; let p: Pair = [1I32, 2I32]; p[1]", 2],
  [`${POINT}type Q = P; let q: Q = P { x : 3 }; q.x`, 3],
  ["type A = U8; type B = A; let x: B = 4U8; x", 4],
  ["type N = I32; fn id(p: N) : N => p; id(7I32)", 7],
  ["type Byte = U8; { type B = Byte; let x: B = 1U8; x }", 1],
  ["type Byte = U8; let x: Byte = 1U8; let y: U8 = x; y", 1],
  // Transparency: an alias works wherever the type it names works.
  [`type S = U8; ${POINT.replace("I32", "U8")}let p = P { x : 2U8 }; p.x`, 2],
  ["type R = &mut I32; let mut v = 1I32; let r: R = &mut v; *r", 1],
  ["type A = [I32; 2]; type B = A; let x: B = [1I32, 2I32]; x[0]", 1],
  ["type B = U8; let a: [B; 2] = [1U8, 2U8]; let b: [U8; 2] = a; b[0]", 1],
  ["type B = U8; let x: B = 1U8; x is U8", 1],
  ["let v = if (true) { type C = U8; let x: C = 1U8; x } else 2U8; v", 1],
  ["let mut i = 0; while (i < 2) { type C = I32; i += 1; } i", 2],
  // A variable and an alias are separate names, so a variable of the same name still reads.
  ["let B = 3; type B = U8; B", 3],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<[string, string]>([
  ["type A = A; 1", "where a type is required"],
  ["type A = U8; type A = I32; 1", "already declared as a type"],
  [`${POINT}type P = U8; 1`, "already declared as a type"],
  ["type B = U8; struct B { x : U8 } 1", "already declared as a type alias"],
  ["struct B { x : U8 } type B = U8; 1", "already declared as a type"],
  ["let x: C = 1U8; type C = U8; x", "where a type is required"],
  ["let r = { type C = U8; 1 }; let x: C = 1U8; x", "where a type is required"],
  ["type B = U8; let r = { type B = U8; 1 }; 1", "already declared as a type"],
  [`${POINT}type Q = P; Q { x : 1 }`, "is a type alias, and a struct literal needs the struct's own name"],
  ["type B = U8 1", "where \";\" is required after a type alias"],
  ["type B U8; 1", "where \"=\" is required after the name of a type alias"],
  ["let type = 1; type", "where a name is required after \"let\""],
])("interpretTuff(%p) is a malformed expression whose cause mentions %p", (input, cause) => {
  const result = outcomeOf(interpretAndCompileTuff(input));

  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.MalformedExpression } });
  expect(result.ok ? "" : result.error.cause).toContain(cause);
});

test("an alias name read as a value is an unknown identifier that names the alias", () => {
  expect(outcomeOf(interpretAndCompileTuff("type B = U8; B"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.UnknownIdentifier },
  });
  expect(outcomeOf(interpretAndCompileTuff("type B = U8; B"))).toMatchObject({
    ok: false,
    error: { cause: expect.stringContaining("is a type alias, which names a type and not a value") },
  });
});

test("an alias keeps its type, so a different sized type is a mismatch", () => {
  expect(outcomeOf(interpretAndCompileTuff("type B = U8; let x: B = 1U8; let y: U16 = x; y"))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TypeMismatch },
  });
});

test.each<[string, string]>([
  ["fn f(x : Nope) : I32 => 1; 1", "Nope"],
  ["extern type P<T>; extern type E; fn f(x : P<Result<I32, E>>) : I32 => 1; 1", "Result"],
])("interpretTuff(%p) names the undeclared type %p", (input, name) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { cause: expect.stringContaining(`no type named "${name}" is declared`) } });
});

test.each<[string, string]>([
  ["let x : I32 = 1 foo", 'found "foo"'],
  ["fn f(x : I32) foo => x; 1", 'found "foo"'],
  ["let x : I32 = 1 234", 'found "234"'],
])("interpretTuff(%p) names the whole token it found (reviewer-provided)", (input, found) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { cause: expect.stringContaining(found) } });
});

test.each<[string, string]>([
  ["let x : Void = 1; 1", "only as a result"],
  ["let x : if = 1; 1", 'found "if"'],
  ["struct S { a : S } 1", "cannot hold itself"],
])("interpretTuff(%p) explains why the name is no type (reviewer-provided)", (input, cause) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { cause: expect.stringContaining(cause) } });
});

test("an undeclared path gets no declaration hint that does not parse (reviewer-provided)", () => {
  const result = outcomeOf(interpretAndCompileTuff("let x : N::Q = 1; 1"));
  expect(!result.ok && result.error.message).not.toContain("struct N::Q");
});
