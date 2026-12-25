// The compiler: emits plain typed JavaScript for a checked program, from the types the check recorded.
import { InterpretTuffReason } from "../../core/diagnostics/reason.ts";
import { err, ok, type Result } from "../../core/diagnostics/result.ts";
import type { TypeTable } from "../../core/semantics/state/query.ts";
import { ExprKind, type Expr } from "../../core/syntax/base/ast.ts";
import { emitExpression } from "./expressions.ts";
import { carriedDrops, consumerNames, declaresDrop, emitLeaving } from "./base/drops.ts";
import { borrowedNames } from "./data/references.ts";
import { boundKind } from "./base/bound.ts";
import { isUnionKind, ValueKind, type Kind } from "../../core/semantics/types/base/kinds.ts";
import { tagOf } from "./base/tags.ts";
import { hostName } from "./items/externs.ts";
import { emitStatements } from "./statements.ts";
import { exportsAfter, type Library } from "./items/exports.ts";
import { hold, type Emitted, type EmitExpression, type EmitStatements, type Env, type Refusal, type Writer } from "./base/writer.ts";

/** The lines with the instances of each generic at its mark. */
function placed(writer: Writer, lines: readonly string[]): readonly string[] {
  return lines.flatMap((line) => {
    const inserted = writer.inserts.get(line);
    return inserted === undefined ? [line] : placed(writer, inserted);
  });
}

/** The refusal of a program for which no more particular one is known. */
const UNWRITTEN: Refusal = {
  reason: InterpretTuffReason.BackendMismatch,
  cause: "the compiler gave no code, since it does not compile a construct that the program uses",
  why: "every program that the front end accepts is to be compiled, and this one was not.",
  fix: "report the source as a bug in tuffc.",
};

/**
 * The JavaScript number a program ends with, written for the kind of its value. The checker refuses every kind that no number or
 * boolean is written from, so only those reach here.
 */
function exitNumber(writer: Writer, value: Emitted): string {
  const { kind } = value;
  if (typeof kind === "string") {
    if (kind === ValueKind.Boolean) return `(${value.js} ? 1 : 0)`;

    return kind === ValueKind.Void ? `(${value.js}, 0)` : value.js;
  }
  if (!isUnionKind(kind)) return value.js;

  const held = hold(writer, value.js, kind).js;
  const boolean = tagOf(writer, ValueKind.Boolean);
  if (boolean === undefined || !kind.members.includes(ValueKind.Boolean)) return `${held}.v`;

  return `(${held}.t === ${boolean} ? (${held}.v ? 1 : 0) : ${held}.v)`;
}

/**
 * The body of a JavaScript function that takes the machine of a run as $ and gives the value the program ends with, or why the
 * program has none. The body takes each host function from $.hosts, unless linked, where the file around it imports them.
 */
export function emitProgram(tree: Expr, types: TypeTable, linked = false, library?: Library): Result<string, Refusal> {
  const writer: Writer = { lines: [], types: { get: (expr) => boundIn(types.get(expr)) }, bindings: new Map(), inserts: new Map(), instances: 0, ownedDrops: new Map(), unannotated: new WeakSet(), namedAhead: new Map(), hoistedGenerics: new Set(), aheadViews: new Map(), lets: new Map(), borrowed: borrowedNames(tree), consumers: consumerNames(tree), hasDrops: declaresDrop(tree), tags: new Map(), structs: new Map(), methods: new Map(), prelude: [], moduleKinds: new Map(), names: 0, hosts: new Set() };
  const boundIn = (kind: Kind | undefined): Kind | undefined => (kind === undefined ? undefined : boundKind(kind, writer.bindings));
  const expression: EmitExpression = (within, env, expr) => emitExpression(within, env, expr, statements);
  const statements: EmitStatements = (within, env, list, result) => emitStatements(within, env, list, expression, result);

  const root: Env = { locals: new Map(), fns: new Map(), drops: carriedDrops(tree), frames: [], fnDepth: 0 };
  const program = tree.kind === ExprKind.Block ? tree : undefined;
  let unexportable: Refusal | undefined;
  const after = program === undefined || library === undefined ? undefined : exportsAfter(writer, tree, program.statements, library, (refused) => (unexportable ??= refused));
  const env = program === undefined ? root : emitStatements(writer, root, program.statements, expression, program.result, after);
  if (unexportable !== undefined) return err(unexportable);
  if (env === undefined) return err(writer.refusal ?? UNWRITTEN);

  const value = expression(writer, env, program === undefined ? tree : program.result);
  if (value === undefined) return err(writer.refusal ?? UNWRITTEN);

  const exit = exitNumber(writer, value);
  emitLeaving(writer, env, 0);
  writer.lines.push("return " + exit + ";");
  const bound = linked ? [] : [...writer.hosts].map((name) => `const ${hostName(name)} = $.hosts[${JSON.stringify(name)}];`);
  return ok([...bound, ...placed(writer, [...writer.prelude, ...writer.lines])].join("\n"));
}
