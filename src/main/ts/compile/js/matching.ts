// Writes match, the let of a pattern, and the test of a pattern. A pattern that borrows its subject, or that takes a module,
// is not written yet.
import { isArrayKind, isStructKind, ValueKind, literalKind, type Kind } from "../../core/semantics/types/kinds.ts";
import { kindOfType } from "../../core/semantics/types/type-test.ts";
import { ExprKind, PatternKind, type Expr, type IsPatternExpr, type LetPatternStatement, type MatchArm, type MatchExpr, type Pattern } from "../../core/syntax/ast.ts";
import { sameStruct } from "../../core/syntax/types/same-type.ts";
import { isCopied, isHeld } from "./kinds.ts";
import { convert, literal } from "./numbers.ts";
import { fresh, hold, type EmitExpression, type Emitted, type Env, type Local, type Writer } from "./writer.ts";

/** The test of whether a value has the shape of a pattern, or undefined for a pattern this backend does not write. */
function shapeTest(pattern: Pattern, value: Emitted): string | undefined {
  const { kind } = value;
  if (pattern.borrowed === true || pattern.module === true || pattern.writable === true || typeof kind === "string") return undefined;
  if (pattern.named !== undefined && !(isStructKind(kind) && sameStruct(kind.struct, pattern.named))) return "false";
  if (pattern.kind === PatternKind.Array) return isArrayKind(kind) ? `${value.js}.length === ${pattern.parts.length}` : "false";
  if (!isStructKind(kind)) return "false";

  return `${pattern.parts.every((part) => kind.struct.fields.some((field) => field.name === part.field))}`;
}

/** Writes a let for each name a pattern binds from a value that has its shape, and gives the names after them. */
function bind(writer: Writer, env: Env, pattern: Pattern, value: Emitted): Env | undefined {
  const { kind } = value;
  if (typeof kind === "string") return undefined;

  const locals = new Map<string, Local>(env.locals);
  for (const [index, part] of pattern.parts.entries()) {
    if (part.name === undefined) continue;

    const at = isStructKind(kind) ? kind.struct.fields.findIndex((field) => field.name === part.field) : index;
    const field = isStructKind(kind) ? kind.struct.fields[at] : undefined;
    const taken = isArrayKind(kind) ? kind.element : field === undefined ? undefined : kindOfType(field.type);
    if (!isHeld(taken)) return undefined;

    const name = fresh(writer, "x");
    writer.lines.push(`let ${name} = ${isCopied(taken) ? `$.copy(${value.js}[${at}])` : `${value.js}[${at}]`};`);
    locals.set(part.name, { name, kind: taken, mutable: part.mutable });
  }

  return { ...env, locals };
}

export function emitLetPattern(writer: Writer, env: Env, stmt: LetPatternStatement, expression: EmitExpression): Env | undefined {
  const value = expression(writer, env, stmt.value);
  const test = value === undefined ? undefined : shapeTest(stmt.pattern, value);
  if (value === undefined || test === undefined) return undefined;
  // A lenient let is one that a pattern test adds to the branch it guards, where the value has the shape.
  if (stmt.lenient !== true && test !== "true") writer.lines.push(`if (!(${test})) $.unmatched();`);

  return bind(writer, env, stmt.pattern, value);
}

export function emitIsPattern(writer: Writer, env: Env, expr: IsPatternExpr, expression: EmitExpression): Emitted | undefined {
  const value = expression(writer, env, expr.operand);
  const test = value === undefined ? undefined : shapeTest(expr.pattern, value);

  return test === undefined ? undefined : hold(writer, test, ValueKind.Boolean);
}

/** The test of whether a case matches the value, which a case _ always does. */
function armTest(arm: MatchArm, value: Emitted): string | undefined {
  if (arm.shape !== undefined) return shapeTest(arm.shape, value);

  const { pattern } = arm;
  const { kind } = value;
  if (pattern === undefined) return "true";
  if (typeof kind !== "string") return "false";
  if (pattern.kind === ExprKind.Boolean) return kind === ValueKind.Boolean ? `${value.js} === ${pattern.value}` : "false";
  if (pattern.kind !== ExprKind.Literal) return "false";

  const fits = pattern.suffix === "" ? kind !== ValueKind.Boolean && kind !== ValueKind.Char : kind === literalKind(pattern.suffix);
  const js = fits ? literal(pattern.value, kind) : undefined;
  // A literal that the type cannot hold equals no value of it.
  return js === undefined ? "false" : `${value.js} === ${js}`;
}

/** Writes each case as a test under one label, which the first case that matches leaves with the result. */
export function emitMatch(writer: Writer, env: Env, expr: MatchExpr, expression: EmitExpression): Emitted | undefined {
  const kind: Kind | undefined = writer.types.get(expr);
  const value = expression(writer, env, expr.scrutinee);
  if (value === undefined || !isHeld(kind)) return undefined;

  const result = fresh(writer, "v");
  writer.lines.push(`let ${result};`, `b${result}: {`);
  for (const arm of expr.arms) {
    const test = armTest(arm, value);
    if (test === undefined) return undefined;
    // A case that can match no value of this type is not written.
    if (test === "false") continue;

    writer.lines.push(`if (${test}) {`);
    const inside = arm.shape === undefined ? env : bind(writer, env, arm.shape, value);
    const given = inside === undefined ? undefined : arm.value === undefined ? undefined : emitArm(writer, inside, arm.value, kind, expression);
    if (given === undefined) return undefined;

    writer.lines.push(`${result} = ${given.js};`, `break b${result};`, "}");
  }

  writer.lines.push("$.unmatched();", "}");
  return { js: result, kind };
}

function emitArm(writer: Writer, env: Env, value: Expr, kind: Kind, expression: EmitExpression): Emitted | undefined {
  const given = expression(writer, env, value);
  return given === undefined ? undefined : convert(writer, given, kind);
}
