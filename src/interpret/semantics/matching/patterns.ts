import { substituteStruct, type Bindings } from "../../syntax/types/instantiate.ts";
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { ExprKind, PatternKind, type Expr, type IsPatternExpr, type LetPatternStatement, type Pattern, type PatternPart, type RefExpr } from "../../syntax/ast.ts";
import type { Scope, Binding } from "../scope.ts";
import { isAggregateCell, toCell } from "../scope.ts";
import { evaluateRef } from "../arrays/references.ts";
import type { EvaluateExpr } from "../arrays/evaluate-array.ts";
import { bindName } from "../functions.ts";
import { type InferKind, type NameKinds } from "../calls/signature.ts";
import { aKind, isArrayKind, isRefKind, isStructKind, isUnionKind, ValueKind, type Kind, type RefKind } from "../types/kinds.ts";
import { kindOfType } from "../types/type-test.ts";
import { booleanValue, type MutableCell, type Value } from "../types/operate.ts";
import { sameStruct } from "../../syntax/types/same-type.ts";

/** A name that a pattern binds, with its kind when the value's kind is known before running. */
export interface Bound {
  readonly name: string;
  readonly mutable: boolean;
  readonly kind: Kind | undefined;
}

/** A name that a pattern binds at run time, with the part of the value it takes. */
export interface BoundValue {
  readonly name: string;
  readonly mutable: boolean;
  readonly value: Value;
}

/** A diagnostic for a pattern that does not fit its value. The file is where the check or the run finds it. */
function mismatch(file: string, source: string, cause: string, why: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.TypeMismatch, file, echoInput(source), cause, why, fix);
}

/** The diagnostic for a pattern whose kind of brackets or braces does not match the value. */
function shapeMismatch(file: string, source: string, pattern: Pattern, value: string, referenced: boolean): InterpretTuffError {
  if (referenced) {
    return mismatch(file, source, `a pattern takes the parts of a value, but the value is ${value}`, "a reference points to the value, and a pattern takes the parts of the value itself.", "read each part through the reference by its index or field, such as let a = r[0];.");
  }

  if (pattern.kind === PatternKind.Array) {
    return mismatch(file, source, `a pattern in brackets takes the parts of an array, but the value is ${value}`, "the brackets name the parts of an array, and this value is not one.", "write a struct pattern in braces, such as { x, y }, or use an array value.");
  }

  return mismatch(file, source, `a pattern in braces takes the fields of a struct, but the value is ${value}`, "the braces name the fields of a struct, and this value is not one.", "write an array pattern in brackets, such as [a, b], or use a struct value.");
}

/** Whether a value is a reference to an array or struct, which a pattern cannot take the parts of. */
function referencesAggregate(value: Kind): boolean {
  return isRefKind(value) && value.referent !== undefined && (isArrayKind(value.referent) || isStructKind(value.referent));
}

/** The diagnostic for an array pattern whose part count is not the array's length. */
function lengthMismatch(file: string, source: string, parts: number, length: number): InterpretTuffError {
  return mismatch(file, source, `the pattern has ${parts} ${parts === 1 ? "part" : "parts"}, but the array has ${length} ${length === 1 ? "element" : "elements"}`, "an array pattern takes exactly one part for each element, so the counts must match.", `write ${length} parts, such as [${Array.from({ length }, (_, i) => `a${i}`).join(", ")}], or change the array.`);
}

/** The diagnostic for a struct field that the pattern names and the struct does not declare. */
function missingField(file: string, source: string, struct: string, field: string, declared: readonly string[]): InterpretTuffError {
  return mismatch(file, source, `the struct "${struct}" has no field "${field}"`, "a pattern in braces can name only the fields that the struct declares.", `name one of the fields ${declared.join(", ")}, or remove this field.`);
}

/** The names a pattern binds when no kind is known for them. */
function unknownKinds(pattern: Pattern): readonly Bound[] {
  return pattern.parts.flatMap((part) => (part.name === undefined ? [] : [{ name: part.name, mutable: part.mutable, kind: undefined }]));
}

/** The kind a name takes from a part: the part's own kind, or a reference to it when the pattern borrows. */
function bindKind(pattern: Pattern, kind: Kind | undefined): Kind | undefined {
  if (pattern.borrowed !== true || kind === undefined) return kind;

  const reference: RefKind = { referent: kind, writable: false };
  return reference;
}

/**
 * The names a pattern binds from a value of the given kind, each with its kind. A kind not known before
 * running gives each name no kind, and the run checks the value instead.
 */
export function boundNames(file: string, source: string, pattern: Pattern, value: Kind | undefined, lenient: boolean): Result<readonly Bound[], InterpretTuffError> {
  if (value === undefined) return ok(unknownKinds(pattern));

  const named = pattern.named;
  if (named !== undefined && isUnionKind(value)) {
    const member = value.members.find((candidate) => isStructKind(candidate) && sameStruct(candidate.struct, named));
    if (member === undefined) return lenient ? ok(unknownKinds(pattern)) : err(shapeMismatch(file, source, pattern, aKind(value), referencesAggregate(value)));

    return boundNames(file, source, pattern, member, lenient);
  }
  if (pattern.named !== undefined && isStructKind(value) && !sameStruct(value.struct, pattern.named)) {
    return lenient ? ok(unknownKinds(pattern)) : err(shapeMismatch(file, source, pattern, aKind(value), referencesAggregate(value)));
  }

  if (pattern.kind === PatternKind.Array) {
    if (!isArrayKind(value)) return err(shapeMismatch(file, source, pattern, aKind(value), referencesAggregate(value)));
    if (value.length !== undefined && value.length !== pattern.parts.length) {
      return lenient ? ok(unknownKinds(pattern)) : err(lengthMismatch(file, source, pattern.parts.length, value.length));
    }

    return ok(pattern.parts.flatMap((part) => (part.name === undefined ? [] : [{ name: part.name, mutable: part.mutable, kind: bindKind(pattern, value.element) }])));
  }

  if (!isStructKind(value)) return err(shapeMismatch(file, source, pattern, aKind(value), referencesAggregate(value)));

  const bound: Bound[] = [];
  for (const part of pattern.parts) {
    const field = value.struct.fields.find((declared) => declared.name === part.field && declared.hidden !== true);
    if (field === undefined) {
      return lenient ? ok(unknownKinds(pattern)) : err(missingField(file, source, value.struct.name, part.field ?? "", value.struct.fields.map((declared) => declared.name)));
    }
    if (part.name !== undefined) bound.push({ name: part.name, mutable: part.mutable, kind: bindKind(pattern, kindOfType(field.type)) });
  }

  return ok(bound);
}

/** The names a run of a pattern binds from a value: each part of the value, under its name. */
export function boundValues(source: string, pattern: Pattern, value: Value): Result<readonly BoundValue[], InterpretTuffError> {
  if (!("elements" in value)) return err(shapeMismatch(FILES.evaluate, source, pattern, "not an array or struct", false));

  if (pattern.kind === PatternKind.Array) {
    if (!isArrayKind(value.kind)) return err(shapeMismatch(FILES.evaluate, source, pattern, "not an array", false));
    if (value.elements.length !== pattern.parts.length) return err(lengthMismatch(FILES.evaluate, source, pattern.parts.length, value.elements.length));

    return ok(pattern.parts.flatMap((part, index) => bindPart(part, value.elements[index])));
  }

  if (!isStructKind(value.kind)) return err(shapeMismatch(FILES.evaluate, source, pattern, "not a struct", false));

  const bound: BoundValue[] = [];
  for (const part of pattern.parts) {
    const index = value.kind.struct.fields.findIndex((field) => field.name === part.field);
    const element = value.elements[index];
    if (element === undefined) {
      return err(missingField(FILES.evaluate, source, value.kind.struct.name, part.field ?? "", value.kind.struct.fields.map((field) => field.name)));
    }

    bound.push(...bindPart(part, element));
  }

  return ok(bound);
}

/**
 * The names a borrowing pattern binds from the cell it borrows: each name is an immutable reference to
 * its part's cell, so the parts are read and not taken, and the borrowed value stays whole.
 */
export function borrowValues(source: string, pattern: Pattern, target: MutableCell): Result<readonly BoundValue[], InterpretTuffError> {
  if (!isAggregateCell(target)) return err(shapeMismatch(FILES.evaluate, source, pattern, "not an array or struct", false));

  if (pattern.kind === PatternKind.Array) {
    if (!isArrayKind(target.kind)) return err(shapeMismatch(FILES.evaluate, source, pattern, "not an array", false));
    if (target.elements.length !== pattern.parts.length) return err(lengthMismatch(FILES.evaluate, source, pattern.parts.length, target.elements.length));

    return ok(pattern.parts.flatMap((part, index) => bindBorrowed(part, target.elements[index])));
  }

  if (!isStructKind(target.kind)) return err(shapeMismatch(FILES.evaluate, source, pattern, "not a struct", false));

  const bound: BoundValue[] = [];
  for (const part of pattern.parts) {
    const index = target.kind.struct.fields.findIndex((field) => field.name === part.field);
    const element = target.elements[index];
    if (element === undefined) {
      return err(missingField(FILES.evaluate, source, target.kind.struct.name, part.field ?? "", target.kind.struct.fields.map((field) => field.name)));
    }

    bound.push(...bindBorrowed(part, element));
  }

  return ok(bound);
}

/** A name bound to an immutable reference to the cell of its part, or nothing when the part is skipped. */
function bindBorrowed(part: PatternPart, element: MutableCell | undefined): readonly BoundValue[] {
  if (part.name === undefined || element === undefined) return [];

  return [{ name: part.name, mutable: false, value: { kind: { referent: element.kind, writable: false }, target: element } }];
}

/**
 * The cell a borrowing pattern borrows from: the named cell for a name, or a new cell holding the value
 * of any other expression, which the parser allows only for a plain name.
 */
function subjectCell(source: string, subject: Expr, scope: Scope, evaluate: EvaluateExpr): Result<MutableCell, InterpretTuffError> {
  if (subject.kind === ExprKind.Identifier) {
    const place = evaluateRef(source, borrowedSubject(subject.name), scope, evaluate);
    return place.ok ? ok(place.value.target) : place;
  }

  const value = evaluate(source, subject, scope);
  if (!value.ok) return value;

  return ok(toCell(value.value));
}

/** The reference expression that borrows a name whole, with no indexes, for the place of the name. */
export function borrowedSubject(name: string): RefExpr {
  return { kind: ExprKind.Ref, name, indexes: [], writable: false };
}

/** The names a borrowing pattern binds from the subject, bound in the scope they are used in. */
export function borrowBound(source: string, pattern: Pattern, subject: Expr, scope: Scope, evaluate: EvaluateExpr): Result<readonly BoundValue[], InterpretTuffError> {
  const cell = subjectCell(source, subject, scope, evaluate);
  if (!cell.ok) return cell;

  return borrowValues(source, pattern, cell.value);
}

/** The name a part binds to its value, or nothing when the part is skipped with _. */
function bindPart(part: PatternPart, value: Value | undefined): readonly BoundValue[] {
  return part.name === undefined || value === undefined ? [] : [{ name: part.name, mutable: part.mutable, value }];
}

/** Checks a let of a pattern: the value is inferred, then each name it binds gets its kind. */
export function checkLetPattern(source: string, stmt: LetPatternStatement, kinds: NameKinds, inferKind: InferKind, file: string): Result<NameKinds, InterpretTuffError> {
  const value = inferKind(source, stmt.value, kinds);
  if (!value.ok) return value;

  const bound = boundNames(file, source, stmt.pattern, value.value, stmt.lenient === true);
  if (!bound.ok) return bound;

  let next: NameKinds = kinds;
  for (const name of bound.value) next = bindName(next, name.name, name.kind);

  return ok(next);
}

/** Runs a let of a pattern: the value is evaluated once, and each name it binds takes its part. */
export function runLetPattern(source: string, stmt: LetPatternStatement, scope: Scope, evaluate: EvaluateExpr): Result<Scope, InterpretTuffError> {
  if (stmt.pattern.borrowed === true) {
    const borrowed = borrowBound(source, stmt.pattern, stmt.value, scope, evaluate);
    if (!borrowed.ok) return borrowed;

    return ok(withBound(scope, borrowed.value));
  }

  const value = evaluate(source, stmt.value, scope);
  if (!value.ok) return value;

  const bound = boundValues(source, stmt.pattern, value.value);
  if (!bound.ok) return bound;

  return ok(withBound(scope, bound.value));
}

/** The scope with each bound name added, or replaced, under its part of the value. */
export function withBound(scope: Scope, bound: readonly BoundValue[]): Scope {
  const bindings = new Map(scope.bindings);
  for (const name of bound) {
    const binding: Binding = { mutable: name.mutable, cell: toCell(name.value) };
    bindings.set(name.name, binding);
  }

  return { ...scope, bindings };
}

/** Whether a value has the shape of a pattern at run time: an array of the same length, or a struct with each named field. */
export function matchesPattern(pattern: Pattern, value: Value, typeArgs: Bindings): boolean {
  if (!("elements" in value)) return false;

  const named = pattern.named === undefined ? undefined : substituteStruct(pattern.named, typeArgs);
  if (named !== undefined && !(isStructKind(value.kind) && sameStruct(value.kind.struct, named))) return false;
  if (pattern.kind === PatternKind.Array) return isArrayKind(value.kind) && value.elements.length === pattern.parts.length;
  if (!isStructKind(value.kind)) return false;

  const fields = value.kind.struct.fields;

  return pattern.parts.every((part) => fields.some((field) => field.name === part.field));
}

/** Checks a pattern test, name is PATTERN, which is a Bool. A shape that cannot match is false, not an error. */
export function checkIsPattern(source: string, expr: IsPatternExpr, kinds: NameKinds, inferKind: InferKind, file: string): Result<Kind | undefined, InterpretTuffError> {
  const operand = inferKind(source, expr.operand, kinds);
  if (!operand.ok) return operand;

  const bound = boundNames(file, source, expr.pattern, operand.value, true);
  if (!bound.ok) return bound;

  return ok(ValueKind.Boolean);
}

/** Runs a pattern test, name is PATTERN, which gives true when the value has the pattern's shape. */
export function runIsPattern(source: string, expr: IsPatternExpr, scope: Scope, evaluate: EvaluateExpr): Result<Value, InterpretTuffError> {
  const operand = evaluate(source, expr.operand, scope);
  if (!operand.ok) return operand;

  return ok(booleanValue(matchesPattern(expr.pattern, operand.value, scope.typeArgs)));
}
