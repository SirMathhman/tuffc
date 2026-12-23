// The standalone compiler: emits plain typed JavaScript for a checked program, from the types the check recorded.
import type { TypeTable } from "../../core/semantics/query.ts";
import { ExprKind, type Expr } from "../../core/syntax/ast.ts";
import { emitExpression } from "./expressions.ts";
import { carriedDrops, consumerNames, declaresDrop, emitLeaving } from "./base/drops.ts";
import { borrowedNames } from "./data/references.ts";
import { boundKind } from "./base/bound.ts";
import type { Kind } from "../../core/semantics/types/kinds.ts";
import { emitStatements } from "./statements.ts";
import { type EmitExpression, type EmitStatements, type Env, type Writer } from "./base/writer.ts";

/** The lines with the instances of each generic at its mark. */
function placed(writer: Writer, lines: readonly string[]): readonly string[] {
  return lines.flatMap((line) => {
    const inserted = writer.inserts.get(line);
    return inserted === undefined ? [line] : placed(writer, inserted);
  });
}

/**
 * The body of a JavaScript function that takes the machine of a run as $ and gives the value the program ends with. Undefined
 * when the program uses something this compiler does not write yet.
 */
export function emitProgram(tree: Expr, types: TypeTable): string | undefined {
  const writer: Writer = { lines: [], types: { get: (expr) => boundIn(types.get(expr)) }, bindings: new Map(), inserts: new Map(), instances: 0, ownedDrops: new Map(), unannotated: new WeakSet(), lets: new Map(), borrowed: borrowedNames(tree), consumers: consumerNames(tree), hasDrops: declaresDrop(tree), tags: new Map(), structs: new Map(), methods: new Map(), prelude: [], names: 0 };
  const boundIn = (kind: Kind | undefined): Kind | undefined => (kind === undefined ? undefined : boundKind(kind, writer.bindings));
  const expression: EmitExpression = (within, env, expr) => emitExpression(within, env, expr, statements);
  const statements: EmitStatements = (within, env, list, result) => emitStatements(within, env, list, expression, result);

  const root: Env = { locals: new Map(), fns: new Map(), drops: carriedDrops(tree), frames: [], fnDepth: 0 };
  const program = tree.kind === ExprKind.Block ? tree : undefined;
  const env = program === undefined ? root : statements(writer, root, program.statements, program.result);
  if (env === undefined) return undefined;

  // A program that ends with anything but a number or a boolean fails when it is run.
  const value = expression(writer, env, program === undefined ? tree : program.result);
  if (value === undefined) return undefined;

  emitLeaving(writer, env, 0);
  writer.lines.push("return " + value.js + ";");
  return placed(writer, [...writer.prelude, ...writer.lines]).join("\n");
}
