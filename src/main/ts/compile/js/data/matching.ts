// Writes match, the let of a pattern, and the test of a pattern.
import { isArrayKind, isRefKind, isStructKind, isText, isUnionKind, ValueKind, literalKind, type Kind } from "../../../core/semantics/types/base/kinds.ts";
import { kindOfType } from "../../../core/semantics/types/type-test.ts";
import { ExprKind, PatternKind, type Expr, type IsPatternExpr, type LetPatternStatement, type MatchArm, type MatchExpr, type Pattern, type StructType } from "../../../core/syntax/base/ast.ts";
import { Operator } from "../../../core/syntax/base/tokenize.ts";
import { isComparedCase } from "../../../core/semantics/control/match.ts";
import { operatorExpansion } from "../../../core/semantics/state/struct-equality.ts";
import { followed } from "./references.ts";
import { isFresh } from "../../../core/syntax/base/access.ts";
import { substituteStruct } from "../../../core/syntax/types/instantiate.ts";
import { sameStruct } from "../../../core/syntax/types/same-type.ts";
import { isCopied, isHeld } from "../base/kinds.ts";
import { emitDrop, emitDue, needsDrop, own } from "../base/drops.ts";
import { tagOf } from "../base/tags.ts";
import { convert, literal } from "./numbers.ts";
import { referenceJs, CHECKED_MATCH, declare, fresh, hold, type EmitExpression, type Emitted, type Env, type Frame, type Local, type Writer } from "../base/writer.ts";

/** The struct a pattern names, which inside an instance of a generic has its type arguments. */
function namedIn(writer: Writer, pattern: Pattern): StructType | undefined {
  return pattern.named === undefined ? undefined : substituteStruct(pattern.named, writer.bindings);
}

/** The test of whether a value has the shape of a pattern, or undefined for a pattern this backend does not write. */
function shapeTest(writer: Writer, pattern: Pattern, value: Emitted): string | undefined {
  const { kind } = value;
  if (pattern.module === true || pattern.writable === true || typeof kind === "string") return undefined;
  if (isUnionKind(kind)) {
    const member = shaped(writer, pattern, value);
    const tag = member === undefined ? undefined : tagOf(writer, member.kind);
    const test = member === undefined ? undefined : shapeTest(writer, pattern, member);
    return test === undefined ? undefined : `${value.js}.t === ${tag} && ${test}`;
  }

  const named = namedIn(writer, pattern);
  if (named !== undefined && !(isStructKind(kind) && sameStruct(kind.struct, named))) return "false";
  // An array of a known length has the shape of a pattern with as many parts, so no test is written.
  if (pattern.kind === PatternKind.Array) return !isArrayKind(kind) ? "false" : kind.length === pattern.parts.length ? "true" : `${value.js}.length === ${pattern.parts.length}`;
  if (!isStructKind(kind)) return "false";

  return `${pattern.parts.every((part) => kind.struct.fields.some((field) => field.name === part.field))}`;
}

/** The value of the member of a union that a pattern names, which is the value itself for any other value. */
function shaped(writer: Writer, pattern: Pattern, value: Emitted): Emitted | undefined {
  const { kind } = value;
  if (typeof kind === "string" || !isUnionKind(kind)) return value;

  const named = namedIn(writer, pattern);
  const member = named === undefined ? undefined : kind.members.find((candidate) => typeof candidate !== "string" && isStructKind(candidate) && sameStruct(candidate.struct, named));
  return member === undefined ? undefined : { js: `${value.js}.v`, kind: member };
}

/** What a borrowing pattern borrows: what the name holds, or for any other expression the value it gave. */
function borrowedValue(env: Env, subject: Expr, value: Emitted): Emitted | undefined {
  if (subject.kind !== ExprKind.Identifier) return value;

  const local = env.locals.get(subject.name);
  return local?.box === undefined ? undefined : { js: `${local.box}[${local.key ?? "0"}]`, kind: local.kind };
}

/** Writes a let for each name a pattern binds from a value that has its shape, and gives the names after them. */
function bind(writer: Writer, env: Env, pattern: Pattern, whole: Emitted): Env | undefined {
  const value = shaped(writer, pattern, whole);
  const kind = value?.kind;
  if (value === undefined || kind === undefined || typeof kind === "string") return undefined;

  const locals = new Map<string, Local>(env.locals);
  for (const [index, part] of pattern.parts.entries()) {
    if (part.name === undefined) continue;

    const field = isStructKind(kind) ? kind.struct.fields.find((declared) => declared.name === part.field) : undefined;
    const taken = isArrayKind(kind) ? kind.element : field === undefined ? undefined : kindOfType(field.type);
    if (isStructKind(kind) && field === undefined) continue;

    const at = field === undefined ? `${index}` : JSON.stringify(field.name);
    if (!isHeld(taken)) return undefined;

    // A borrowing pattern names a reference to each part, which stays where it is.
    if (pattern.borrowed === true) {
      locals.set(part.name, declare(writer, part.name, referenceJs(value.js, at), { referent: taken, writable: false }, part.mutable));
      continue;
    }

    locals.set(part.name, declare(writer, part.name, isCopied(taken) ? `$.copy(${value.js}[${at}])` : `${value.js}[${at}]`, taken, part.mutable));
    // A struct or array that a name takes is gone from the value, which then does not drop it.
    if (typeof taken !== "string" && !isCopied(taken) && needsDrop(env.drops, taken)) writer.lines.push(`${value.js}[${at}] = undefined;`);
  }

  return { ...env, locals };
}

export function emitLetPattern(writer: Writer, env: Env, stmt: LetPatternStatement, expression: EmitExpression): Env | undefined {
  const given = expression(writer, env, stmt.value);
  const value = given === undefined || stmt.pattern.borrowed !== true ? given : borrowedValue(env, stmt.value, given);
  const test = value === undefined ? undefined : shapeTest(writer, stmt.pattern, value);
  if (value === undefined || test === undefined) return undefined;
  // A lenient let is one that a pattern test adds to the branch it guards, where the value has the shape.
  // A let whose pattern the checker has not proven to take the value is refused before the run, so the compiler writes no test for it.
  if (stmt.lenient !== true && test !== "true") {
    writer.refusal = CHECKED_MATCH;
    return undefined;
  }

  const bound = bind(writer, env, stmt.pattern, value);
  // A pattern test only reads its subject. Any other pattern ends what no name of it takes.
  if (bound !== undefined && stmt.test !== true && stmt.pattern.borrowed !== true) emitDrop(writer, env.drops, value.js, value.kind);

  return bound;
}

export function emitIsPattern(writer: Writer, env: Env, expr: IsPatternExpr, expression: EmitExpression): Emitted | undefined {
  const value = expression(writer, env, expr.operand);
  const test = value === undefined ? undefined : shapeTest(writer, expr.pattern, value);

  return test === undefined ? undefined : hold(writer, test, ValueKind.Boolean);
}

/** The test of whether a case matches the value, which a case _ always does. */
function armTest(writer: Writer, env: Env, arm: MatchArm, value: Emitted, expression: EmitExpression): string | undefined {
  if (arm.shape !== undefined) return shapeTest(writer, arm.shape, value);

  const { pattern } = arm;
  const { kind } = value;
  if (pattern === undefined) return "true";
  if (isComparedCase(pattern)) return comparedTest(writer, env, arm, pattern, value, expression);
  if (typeof kind !== "string") {
    if (!isUnionKind(kind)) return "false";

    // A case takes a union value when its literal equals the value of some member.
    const tests = kind.members.flatMap((member) => {
      const test = armTest(writer, env, arm, { js: `${value.js}.v`, kind: member }, expression);
      return test === undefined || test === "false" ? [] : [`${value.js}.t === ${tagOf(writer, member)} && ${test}`];
    });
    return tests.length === 0 ? "false" : tests.map((test) => `(${test})`).join(" || ");
  }
  if (pattern.kind === ExprKind.Boolean) return kind === ValueKind.Boolean ? `${value.js} === ${pattern.value}` : "false";
  if (pattern.kind !== ExprKind.Literal) return "false";

  const fits = pattern.suffix === "" ? kind !== ValueKind.Boolean && kind !== ValueKind.Char : kind === literalKind(pattern.suffix);
  const js = fits ? literal(pattern.value, kind) : undefined;
  // A literal that the type cannot hold equals no value of it.
  return js === undefined ? "false" : `${value.js} === ${js}`;
}

/** The test of a case that names a variable or a string, which compares as == does. */
function comparedTest(writer: Writer, env: Env, arm: MatchArm, pattern: Expr, value: Emitted, expression: EmitExpression): string | undefined {
  const expansion = operatorExpansion(arm);
  if (expansion !== undefined) return expression(writer, env, expansion)?.js;

  const given = expression(writer, env, pattern);
  if (given === undefined) return undefined;

  return isText(value.kind) ? compareText(writer, Operator.Equal, value, given)?.js : `${value.js} === ${given.js}`;
}

/** == and != of two strings compare their bytes, seen through any references. */
export function compareText(writer: Writer, op: Operator, left: Emitted, right: Emitted): Emitted | undefined {
  if ((op !== Operator.Equal && op !== Operator.NotEqual) || !isText(right.kind)) return undefined;

  const bytes = [left, right].map((side) => {
    let value: Emitted | undefined = side;
    while (value !== undefined && typeof value.kind !== "string" && isRefKind(value.kind)) value = followed(writer, value);

    return value?.js;
  });
  return bytes.includes(undefined) ? undefined : hold(writer, `${op === Operator.Equal ? "" : "!"}$.sameText(${bytes.join(", ")})`, ValueKind.Boolean);
}

/** Writes each case as a test under one label, which the first case that matches leaves with the result. */
export function emitMatch(writer: Writer, env: Env, expr: MatchExpr, expression: EmitExpression): Emitted | undefined {
  const kind: Kind | undefined = writer.types.get(expr);
  const value = expression(writer, env, expr.scrutinee);
  if (value === undefined || !isHeld(kind)) return undefined;

  // The match takes a new value, or one that a shape case moves out of its name, so what no name of the case takes ends here.
  const takes = isFresh(expr.scrutinee) || expr.arms.some((arm) => arm.shape !== undefined && arm.shape.borrowed !== true);
  const result = fresh(writer, "v");
  writer.lines.push(`let ${result};`, `b${result}: {`);
  for (const arm of expr.arms) {
    const test = armTest(writer, env, arm, value, expression);
    if (test === undefined) return undefined;
    // A case that can match no value of this type is not written.
    if (test === "false") continue;

    writer.lines.push(`if (${test}) {`);
    // The names of a case that takes its value apart own their parts, and end with the case.
    const frame: Frame = [];
    const subject = arm.shape?.borrowed === true ? borrowedValue(env, expr.scrutinee, value) : value;
    let inside = arm.shape === undefined || subject === undefined ? env : bind(writer, env, arm.shape, subject);
    if (inside === undefined || subject === undefined) return undefined;

    if (takes && arm.shape === undefined) emitDrop(writer, env.drops, value.js, value.kind);
    else if (takes) {
      emitDrop(writer, env.drops, value.js, value.kind);
      for (const name of arm.shape?.borrowed === true ? [] : (arm.shape?.parts.flatMap((part) => part.name ?? []) ?? [])) {
        const local = inside.locals.get(name);
        if (local !== undefined) inside = { ...inside, locals: new Map(inside.locals).set(name, own(writer, env.drops, frame, local, 0)) };
      }
    }

    const given = arm.value === undefined ? undefined : emitArm(writer, { ...inside, frames: [...env.frames, frame] }, arm.value, kind, expression);
    if (given === undefined) return undefined;

    writer.lines.push(`${result} = ${given.js};`);
    emitDue(writer, frame);
    writer.lines.push(`break b${result};`, "}");
  }

  // The checker proves that the cases cover every value, so no fall through is written after them.

  writer.lines.push("}");
  return { js: result, kind };
}

function emitArm(writer: Writer, env: Env, value: Expr, kind: Kind, expression: EmitExpression): Emitted | undefined {
  const given = expression(writer, env, value);
  return given === undefined ? undefined : convert(writer, given, kind);
}
