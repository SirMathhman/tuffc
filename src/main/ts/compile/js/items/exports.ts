// Writes the exports of an entry module: each exported fn is kept, with the shapes of its signature, by a run that loads the
// file. That run stops after the fns, so it runs no statement of the program.
import { InterpretTuffReason } from "../../../core/diagnostics/reason.ts";
import { err, ok, type Result } from "../../../core/diagnostics/result.ts";
import { allResults } from "../../../core/diagnostics/result-loops.ts";
import { droppedBy } from "../../../core/semantics/types/drop-keys.ts";
import { resolveStruct } from "../../../core/semantics/types/this-result.ts";
import { typeOfKind } from "../../../core/semantics/types/kind-type.ts";
import { ValueKind, type Kind } from "../../../core/semantics/types/base/kinds.ts";
import { ExprKind, StatementKind, TypeKind, type Expr, type FnStatement, type Statement } from "../../../core/syntax/base/ast.ts";
import { moduleBuilder } from "../../../core/syntax/statements/declarations/parse-module.ts";
import type { ParamShape } from "../../../runtime/run.ts";
import type { Shape } from "../../../runtime/boundary.ts";
import type { Env, Refusal, Writer } from "../base/writer.ts";
import { exportRules, shapeOfType, type ShapeProblem } from "./shapes.ts";

/** The signature of an exported fn. A fn that gives Void has no result shape. */
export interface ExportedSignature {
  readonly name: string;
  readonly params: readonly ParamShape[];
  readonly result?: Shape;
}

/** The out fns of an entry module, and what receives their signatures once they are written. */
export interface Library {
  readonly names: readonly string[];
  readonly declare: (fns: readonly ExportedSignature[]) => void;
}

function refusal(cause: string, fix: string): Refusal {
  const why = "TypeScript passes and receives plain values and loads the file without running its program, so only fns that need neither more than these can be exported.";
  return { reason: InterpretTuffReason.Export, cause, why, fix };
}

/** The first statement that loading must not run, or undefined when the statement only declares. */
function running(stmt: Statement): Statement | undefined {
  if (stmt.kind === StatementKind.OutFn || stmt.kind === StatementKind.Satisfies) return undefined;
  if (stmt.kind === StatementKind.LetPattern) return stmt.pattern.module === true ? undefined : stmt;
  if (stmt.kind === StatementKind.Namespace) return firstRunning(stmt.statements);
  // A module is a fn that builds it and a let that calls that fn, so its body is what runs.
  if (stmt.kind === StatementKind.Let) return stmt.value.kind === ExprKind.Call && stmt.value.name === moduleBuilder(stmt.name) ? undefined : stmt;
  if (stmt.kind !== StatementKind.Fn) return stmt;

  return stmt.name.startsWith(moduleBuilder("")) && stmt.body.kind === ExprKind.Block ? firstRunning(stmt.body.statements) : undefined;
}

function firstRunning(statements: readonly Statement[]): Statement | undefined {
  for (const stmt of statements) {
    const found = running(stmt);
    if (found !== undefined) return found;
  }

  return undefined;
}

function isFn(node: object): node is FnStatement {
  return "kind" in node && node.kind === StatementKind.Fn;
}

/** The ids of the structs that have a drop of their own, anywhere in the tree. */
function droppedStructs(node: unknown, ids = new Set<number>(), seen = new Set<object>()): ReadonlySet<number> {
  if (typeof node !== "object" || node === null || seen.has(node)) return ids;

  seen.add(node);
  if (isFn(node) && node.drops === undefined && droppedBy(node) !== undefined) {
    const type = node.params[0]?.type;
    if (type?.kind === TypeKind.Struct) ids.add(resolveStruct(type).id);
  }
  for (const child of Object.values(node)) droppedStructs(child, ids, seen);

  return ids;
}

/** The signature of an exported fn that gives a result of the kind, or why it has none. */
function signatureOf(stmt: FnStatement, result: Kind, dropped: ReadonlySet<number>): Result<ExportedSignature, Refusal> {
  const { name } = stmt;
  const rules = exportRules(dropped);
  const unsupported = (problem: ShapeProblem, subject: string, verb: string, fix: string): Refusal => refusal(problem.cause ?? `${subject} of the exported fn "${name}" has a type that TypeScript cannot ${verb}`, fix);
  return allResults(stmt.params, (param) =>
    shapeOfType(param.type, rules)
      .map((shape): ParamShape => ({ name: param.name, shape }))
      .mapErr((problem) => unsupported(problem, `the parameter "${param.name}"`, "pass", `change the type of "${param.name}", or remove the "out" of "${name}".`)),
  ).andThen((params) => {
    if (result === ValueKind.Void) return ok({ name, params });

    const declared = stmt.returnType.kind === TypeKind.Inferred ? typeOfKind(result) : stmt.returnType;
    const fix = `change the result type of "${name}", or remove its "out".`;
    const shaped: Result<Shape, ShapeProblem> = declared === undefined ? err({}) : shapeOfType(declared, rules);
    return shaped.map((shape) => ({ name, params, result: shape })).mapErr((problem) => unsupported(problem, "the result", "receive", fix));
  });
}

/** Why the statements ahead of the last export cannot stand there, or undefined when they only declare. */
function loadProblem(list: readonly Statement[], name: string): Refusal | undefined {
  const found = firstRunning(list);
  if (found === undefined) return undefined;

  const before = found.kind === StatementKind.Let ? `a top-level let, "${found.name}"` : "a statement that runs";
  return refusal(`the exported fn "${name}" comes after ${before}, in the entry or a module it reaches`, `move "out fn ${name}" and the fns it needs above it, and keep only declarations in the modules the entry reaches.`);
}

/**
 * What to call after each statement of the program, which writes the exports once the last exported fn, and the fns declared
 * beside it, are written. refuse receives why an export cannot be written.
 */
export function exportsAfter(writer: Writer, tree: Expr, list: readonly Statement[], library: Library, refuse: (refused: Refusal) => void): (index: number, env: Env) => void {
  const found = list.flatMap((stmt, index) => (stmt.kind === StatementKind.Fn && library.names.includes(stmt.name) ? [{ stmt, index }] : []));
  let last = found.at(-1)?.index ?? -1;
  while (list[last + 1]?.kind === StatementKind.Fn) last += 1;

  const problem = loadProblem(list.slice(0, last + 1), found.at(-1)?.stmt.name ?? "");
  if (problem !== undefined) refuse(problem);

  return (index, env) => {
    if (index !== last || problem !== undefined) return;

    const dropped = droppedStructs(tree);
    const signatures: ExportedSignature[] = [];
    const kept: string[] = [];
    for (const { stmt } of found) {
      const fn = env.fns.get(stmt.name);
      if (stmt.typeParams.length > 0 || fn === undefined || fn.instance !== undefined) {
        refuse(refusal(`the exported fn "${stmt.name}" is generic`, `write "${stmt.name}" without type parameters, or remove its "out".`));
        return;
      }

      const signature = signatureOf(stmt, fn.result, dropped);
      const failed = signature.match(
        (made) => {
          signatures.push(made);
          kept.push(`$.exports[${JSON.stringify(made.name)}] = { call: ${fn.name}, params: ${JSON.stringify(made.params)}, result: ${made.result === undefined ? "undefined" : JSON.stringify(made.result)} };`);
          return undefined;
        },
        (refused) => refused,
      );
      if (failed !== undefined) {
        refuse(failed);
        return;
      }
    }

    library.declare(signatures);
    writer.lines.push("if ($.exports !== undefined) {", ...kept, "return 0;", "}");
  };
}
