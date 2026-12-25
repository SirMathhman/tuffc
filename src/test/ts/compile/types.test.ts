// The compiler emits typed JavaScript from the table of types the check records, so every expression a compiled program runs
// must have one.
import { expect, test } from "bun:test";
import type { TypeTable } from "../../../main/ts/core/semantics/state/query.ts";
import { ExprKind, type Expr } from "../../../main/ts/core/syntax/base/ast.ts";
import { frontEnd } from "../../../main/ts/interpret/front-end.ts";
import { guarded } from "../guards.ts";
import { outcomeOf } from "../outcome.ts";

const EXPRESSIONS: ReadonlySet<unknown> = new Set(Object.values(ExprKind));

/** Keys under which a node holds types and patterns, which share kind strings with expressions. */
const NOT_EXPRESSIONS: ReadonlySet<string> = new Set(["type", "annotation", "returnType", "typeArgs", "contract", "template", "pattern", "shape", "params", "result_type", "struct", "resolution"]);

/** A statement if or block has the kind string of the expression form, and is no expression. */
function isStatement(node: object): boolean {
  if (!("kind" in node)) return false;
  if (node.kind === ExprKind.Block) return !("result" in node) || node.result === undefined;

  return node.kind === ExprKind.If && "thenBranch" in node && Array.isArray(node.thenBranch);
}

function isExpression(node: object): node is Expr {
  return "kind" in node && EXPRESSIONS.has(node.kind) && !isStatement(node);
}

/** The kinds of the expressions under node that have no type. */
function untyped(node: unknown, types: TypeTable, seen = new Set<unknown>()): string[] {
  if (typeof node !== "object" || node === null || seen.has(node)) return [];

  seen.add(node);
  const own = isExpression(node) && types.get(node) === undefined ? [node.kind] : [];

  return [...own, ...Object.entries(node).flatMap(([key, child]) => (NOT_EXPRESSIONS.has(key) ? [] : untyped(child, types, seen)))];
}

test.each([
  "let mut x = 1U8; x = plusU8(x, 2U8); if (x > 2U8) { x = 1U8; } x",
  "fn add(a : I32, b : I32) => plusI32(a, b); let f = add; plusI32(f(1I32, 2I32), add(3I32, 4I32))",
  "let mut i = 0; while (i < 3) { i += 1; } for (e in [1, 2]) { i += e; } i",
  "let x: [I32; 2] = [1, 2]; let a: [[U8 | Bool; 1]; 2] = [[1U8], [true]]; plusI32(x[1], (if (a[1][0] is Bool) 1I32 else 0I32))",
  "struct P { x : I32, y : I32 } let p = P { x : 3, y : 4 }; let r = &p; let rr = &r; plusI32((**rr).x, { yield p.y; 0I32 })",
  "let c = 2I32; let g = (v : I32) => plusI32(v, c); g(1I32)",
  "fn A(v : I32) => { out fn get() => v; this } let a = A(4I32); let f = A::get; plusI32(f(&a), a.get())",
  "struct Some<T> { field : T } struct None<T> {} type O = Some<I32> | None<I32>; let o : O = Some<I32> { field : 2I32 }; match (o) { case Some<I32> { field } => field; case None<I32> {} => 0I32; }",
])("every expression of %s has a type", (source) => {
  const types: TypeTable = new Map();
  const tree = outcomeOf(frontEnd(guarded(source), [], undefined, types));

  expect(tree.ok ? untyped(tree.value, types) : tree.error.message).toEqual([]);
});
