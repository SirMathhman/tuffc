// The standalone compiler: emits plain typed JavaScript for a checked program, from the types the check recorded.
import type { TypeTable } from "../../core/semantics/query.ts";
import { ExprKind, type Expr } from "../../core/syntax/ast.ts";
import { emitExpression } from "./expressions.ts";
import { consumerNames, declaresDrop, emitLeaving } from "./base/drops.ts";
import { borrowedNames } from "./data/references.ts";
import { emitStatements } from "./statements.ts";
import { type EmitExpression, type EmitStatements, type Env, type Writer } from "./base/writer.ts";

/**
 * The body of a JavaScript function that takes the machine of a run as $ and gives the value the program ends with. Undefined
 * when the program uses something this compiler does not write yet.
 */
export function emitProgram(tree: Expr, types: TypeTable): string | undefined {
  const writer: Writer = { lines: [], types, borrowed: borrowedNames(tree), consumers: consumerNames(tree), hasDrops: declaresDrop(tree), tags: new Map(), structs: new Map(), methods: new Map(), prelude: [], names: 0 };
  const expression: EmitExpression = (within, env, expr) => emitExpression(within, env, expr, statements);
  const statements: EmitStatements = (within, env, list, result) => emitStatements(within, env, list, expression, result);

  const root: Env = { locals: new Map(), fns: new Map(), drops: new Map(), frames: [], fnDepth: 0 };
  const program = tree.kind === ExprKind.Block ? tree : undefined;
  const env = program === undefined ? root : statements(writer, root, program.statements, program.result);
  if (env === undefined) return undefined;

  // A program that ends with an array or a struct fails, which this backend does not write.
  const value = expression(writer, env, program === undefined ? tree : program.result);
  if (value === undefined || typeof value.kind !== "string") return undefined;

  emitLeaving(writer, env, 0);
  writer.lines.push("return " + value.js + ";");
  return [...writer.prelude, ...writer.lines].join("\n");
}
