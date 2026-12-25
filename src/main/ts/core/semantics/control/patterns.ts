import { dropCell, dropOwnerOf } from "../drop/owner.ts";
import { substituteStruct, type Bindings } from "../../syntax/types/instantiate.ts";
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { ExprKind, PatternKind, type CallExpr, type Expr, type IsPatternExpr, type LetPatternStatement, type MethodDecl, type Pattern, type PatternPart, type RefExpr, type StructType } from "../../syntax/base/ast.ts";
import { FnMode } from "../../syntax/nodes/ast-kinds.ts";
import type { Scope, Binding } from "../state/scope.ts";
import { isAggregateCell, toCell, valueOf } from "../state/scope.ts";
import { evaluateRef } from "../arrays/references.ts";
import type { EvaluateExpr } from "../arrays/evaluate-array.ts";
import { bindName } from "../functions/functions.ts";
import { type InferKind, type NameKinds } from "../calls/signature/signature.ts";
import { runFn } from "../calls/evaluate-call.ts";
import { evaluateMethodCall } from "../calls/method-call.ts";
import { aKind, isArrayKind, isRefKind, isStructKind, isUnionKind, movesOnRead, ValueKind, type FnKind, type Kind, type RefKind } from "../types/base/kinds.ts";
import { kindOfType } from "../types/type-test.ts";
import { booleanValue, type MutableCell, type Value } from "../types/base/operate.ts";
import type { FnCall, FnValue, RefValue } from "../types/base/values.ts";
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

/** The diagnostic for an array pattern given an array whose length is not known before the run. */
function unknownLength(file: string, source: string, parts: number): InterpretTuffError {
  return mismatch(file, source, `the pattern has ${parts} ${parts === 1 ? "part" : "parts"}, but the length of the array is not known before the run`, "an array pattern takes exactly one part for each element, and an array whose length the checker cannot see may have any number of them.", "give the array a length the checker can see, such as an array literal, or take the parts of a value of a known length.");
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
  if (pattern.writable === true && pattern.module !== true) return err(writableNotModule(file, source, value));
  if (pattern.module === true) return isStructKind(value) ? moduleBound(file, source, pattern, value.struct) : err(shapeMismatch(file, source, pattern, aKind(value), false));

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
    // An array whose length the checker cannot see may have any number of elements, so the run would have to decide the pattern.
    if (!lenient && value.length === undefined && value.slice !== true) return err(unknownLength(file, source, pattern.parts.length));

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
    return place.map((placeValue) => placeValue.target);
  }

  const value = evaluate(source, subject, scope);
  return value.map((valueValue) => toCell(valueValue));
}

/** The reference expression that borrows a name whole, with no indexes, for the place of the name. */
export function borrowedSubject(name: string): RefExpr {
  return { kind: ExprKind.Ref, name, indexes: [], writable: false };
}

/** The prefix of the names a method value gives its arguments. A source cannot spell it, since # starts no name. */
const ARGUMENT_PREFIX = "#arg";

/** The diagnostic for a &mut pattern whose value is not a module, which is the only value that it can write. */
function writableNotModule(file: string, source: string, value: Kind): InterpretTuffError {
  return mismatch(file, source, `a &mut pattern takes the fields of a module, but the value is ${aKind(value)}`, "a writable borrowing pattern writes through the fields of a module, and only a module has them to write.", "remove mut after &, such as let &{ x } = value;, or name a module as the value.");
}

/** The names a module pattern can take: its fields that are not hidden, and its methods that are not private. */
function moduleMembers(struct: StructType): readonly string[] {
  const fields = struct.fields.filter((field) => field.hidden !== true).map((field) => field.name);
  const methods = (struct.methods ?? []).filter((method) => method.private !== true).map((method) => method.name);

  return [...fields, ...methods];
}

/** The kind of a method value: its parameter kinds, its result kind, and FnMut when it writes the module. */
function methodKind(method: MethodDecl): FnKind {
  return { params: method.params.map((param) => kindOfType(param.type)), result: kindOfType(method.returnType), mode: method.mutates === true ? FnMode.FnMut : FnMode.Fn, ofModule: true };
}

/** The diagnostic for a module pattern that names a field or method the module does not declare. */
function unknownMember(file: string, source: string, struct: StructType, name: string): InterpretTuffError {
  const members = moduleMembers(struct);
  const fix = members.length > 0 ? `name one of ${members.join(", ")}, or remove this name.` : "remove this name, since the module declares no fields or methods to bind.";
  return mismatch(file, source, `the module "${struct.name}" has no field or method named "${name}"`, "a pattern names the fields and methods that a module declares, and this name is neither, so it has nothing to bind.", fix);
}

/** The diagnostic for a field a let by name would copy, which is not copy: an array, a reference, or a struct that is not copy. */
function notCopy(file: string, source: string, struct: StructType, name: string): InterpretTuffError {
  return mismatch(file, source, `the field "${name}" of module "${struct.name}" is not copy, so a let by name cannot take it`, "a let by name copies its field, and only a number, a boolean, or a copy struct can be copied this way.", `take it with a borrowing pattern, such as let &{ ${name} } = ${struct.name};, or write let &mut { ${name} } = ${struct.name}; to write it.`);
}

/**
 * The names a module pattern binds, checked against the module's struct: a field by name must be copy, a borrowed field is a reference
 * (writable for &mut), and a method is a function value. A bracket pattern is refused, since a module's members are named.
 */
function moduleBound(file: string, source: string, pattern: Pattern, struct: StructType): Result<readonly Bound[], InterpretTuffError> {
  if (pattern.kind === PatternKind.Array) return err(mismatch(file, source, `the module "${struct.name}" is taken in brackets, where braces are required`, "a module has named fields and methods, not numbered parts, so a pattern names them in braces.", `write the names in braces, such as let { x } = ${struct.name};.`));

  const bound: Bound[] = [];
  for (const part of pattern.parts) {
    const name = part.field ?? "";
    const field = struct.fields.find((declared) => declared.name === name && declared.hidden !== true);
    const method = struct.methods?.find((declared) => declared.name === name && declared.private !== true);
    if (field === undefined && method === undefined) return err(unknownMember(file, source, struct, name));
    if (part.name === undefined) continue;

    if (field !== undefined) {
      const kind = kindOfType(field.type);
      if (pattern.borrowed !== true && movesOnRead(kind)) return err(notCopy(file, source, struct, name));

      const bindingKind: Kind = pattern.borrowed === true ? { referent: kind, writable: pattern.writable === true } : kind;
      bound.push({ name: part.name, mutable: part.mutable, kind: bindingKind });
    } else if (method !== undefined) {
      if ((method.modules?.length ?? 0) > 0) return err(mismatch(file, source, `the out fn "${name}" of the module "${struct.name}" calls another module, so it cannot be taken as a value`, "a function value does not carry the modules it reads and changes, so nothing would track them.", `call it as ${struct.name}.${name}(...) instead.`));

      bound.push({ name: part.name, mutable: part.mutable, kind: methodKind(method) });
    }
  }

  return ok(bound);
}

/**
 * Runs a let of a module pattern. The module is read in place and never moved: a by-name field is copied, a borrowed one is a
 * reference to its cell (writable for &mut), and a method is a function value that runs it on the module.
 */
function runModuleLet(source: string, pattern: Pattern, name: string, scope: Scope, evaluate: EvaluateExpr): Result<readonly BoundValue[], InterpretTuffError> {
  return evaluateRef(source, borrowedSubject(name), scope, evaluate).andThen((place) => boundMembers(source, pattern, name, scope, evaluate, place.target));
}

/** The names that a module pattern binds from the cell of the module. */
function boundMembers(source: string, pattern: Pattern, name: string, scope: Scope, evaluate: EvaluateExpr, target: MutableCell): Result<readonly BoundValue[], InterpretTuffError> {
  if (!isAggregateCell(target) || !isStructKind(target.kind)) return err(mismatch(FILES.evaluate, source, `the module "${name}" is not a struct when it is run`, "a module is always the one struct that its let builds, so its name holds a struct.", "this is a bug in how the module is lowered: the name must hold the struct its module builds."));

  const struct = target.kind.struct;
  const bound: BoundValue[] = [];
  for (const part of pattern.parts) {
    if (part.name === undefined) continue;

    const index = struct.fields.findIndex((declared) => declared.name === part.field && declared.hidden !== true);
    const element = target.elements[index];
    const method = struct.methods?.find((declared) => declared.name === part.field && declared.private !== true);
    if (index >= 0 && element !== undefined) {
      bound.push({ name: part.name, mutable: part.mutable, value: moduleField(pattern, element) });
    } else if (method !== undefined) {
      const value: FnValue = { kind: methodKind(method), call: moduleCall(name, method.name, scope, evaluate) };
      bound.push({ name: part.name, mutable: part.mutable, value });
    }
  }

  return ok(bound);
}

/** The value a module field binds to: a copy of it, or a reference to its cell when the pattern borrows, writable for &mut. */
function moduleField(pattern: Pattern, element: MutableCell): Value {
  if (pattern.borrowed !== true) return valueOf(element);

  const reference: RefValue = { kind: { referent: element.kind, writable: pattern.writable === true }, target: element };
  return reference;
}

/** The call of a method value: it binds its arguments under names of its own, then runs the method on the module in the scope it was bound in. */
function moduleCall(name: string, method: string, scope: Scope, evaluate: EvaluateExpr): FnCall {
  return (source, args) => {
    const bindings = new Map(scope.bindings);
    const call: CallExpr = { kind: ExprKind.Call, name: method, typeArgs: [], args: args.map((arg, index) => argumentNamed(bindings, index, arg)) };

    // The arguments are values already, so none of them can leave the call.
    return evaluateMethodCall(source, call, name, { ...scope, bindings }, evaluate, runFn, () => ok(undefined));
  };
}

/** Binds one argument of a method value under its own name, and returns the expression that reads it. */
function argumentNamed(bindings: Map<string, Binding>, index: number, value: Value): Expr {
  const key = `${ARGUMENT_PREFIX}${index}`;
  bindings.set(key, { mutable: false, cell: toCell(value) });

  return { kind: ExprKind.Identifier, name: key, alias: false };
}

/** The names a borrowing pattern binds from the subject, bound in the scope they are used in. */
export function borrowBound(source: string, pattern: Pattern, subject: Expr, scope: Scope, evaluate: EvaluateExpr): Result<readonly BoundValue[], InterpretTuffError> {
  return subjectCell(source, subject, scope, evaluate).andThen((cell) => borrowValues(source, pattern, cell));
}

/** The name a part binds to its value, or nothing when the part is skipped with _. */
function bindPart(part: PatternPart, value: Value | undefined): readonly BoundValue[] {
  return part.name === undefined || value === undefined ? [] : [{ name: part.name, mutable: part.mutable, value }];
}

/** Checks a let of a pattern: the value is inferred, then each name it binds gets its kind. */
export function checkLetPattern(source: string, stmt: LetPatternStatement, kinds: NameKinds, inferKind: InferKind, file: string): Result<NameKinds, InterpretTuffError> {
  const value = inferKind(source, stmt.value, kinds);
  return value.andThen((valueValue) => boundNames(file, source, stmt.pattern, valueValue, stmt.lenient === true).andThen((bound) => {
    let next: NameKinds = kinds;
    for (const name of bound) next = bindName(next, name.name, name.kind, false, name.mutable);

    return ok(next);
  }));
}

/** Runs a let of a pattern: the value is evaluated once, and each name it binds takes its part. */
export function runLetPattern(source: string, stmt: LetPatternStatement, scope: Scope, evaluate: EvaluateExpr): Result<Scope, InterpretTuffError> {
  if (stmt.pattern.module === true && stmt.value.kind === ExprKind.Identifier) {
    return runModuleLet(source, stmt.pattern, stmt.value.name, scope, evaluate).map((bound) => withBound(scope, bound));
  }
  if (stmt.pattern.borrowed === true) {
    return borrowBound(source, stmt.pattern, stmt.value, scope, evaluate).map((borrowed) => withBound(scope, borrowed));
  }

  const value = evaluate(source, stmt.value, scope);
  return value.andThen((valueValue) => {
    return boundValues(source, stmt.pattern, valueValue).andThen((bound) => {
      // A pattern test only reads its subject, which still owns every part.
      if (stmt.test === true) return ok(withBound(scope, bound));

      const dropped = dropRest(source, stmt.pattern, valueValue, scope, evaluate);
      return dropped.map(() => withBound(scope, bound, true));
    });
  });
}

/** Drops what a pattern leaves of the value it takes apart: its own drop, and each part that no name takes. */
export function dropRest(source: string, pattern: Pattern, value: Value, scope: Scope, evaluate: EvaluateExpr): Result<undefined, InterpretTuffError> {
  const cell = toCell(value);
  if (isAggregateCell(cell)) {
    const fields = isStructKind(cell.kind) ? cell.kind.struct.fields : undefined;
    for (const [index, element] of cell.elements.entries()) {
      const part = fields === undefined ? pattern.parts[index] : pattern.parts.find((candidate) => candidate.field === fields[index]?.name);
      if (part?.name !== undefined && isAggregateCell(element)) element.gone = true;
    }
  }

  return dropCell(source, cell, scope, { evaluateExpr: evaluate, run: runFn });
}

/** The scope with each bound name added, or replaced, under its part of the value. */
export function withBound(scope: Scope, bound: readonly BoundValue[], owned = false): Scope {
  const bindings = new Map(scope.bindings);
  for (const name of bound) {
    const binding: Binding = { mutable: name.mutable, cell: toCell(name.value), owner: owned ? dropOwnerOf(scope, name.value) : undefined };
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
  return inferKind(source, expr.operand, kinds).andThen((operand) => boundNames(file, source, expr.pattern, operand, true).map(() => ValueKind.Boolean));
}

/** Runs a pattern test, name is PATTERN, which gives true when the value has the pattern's shape. */
export function runIsPattern(source: string, expr: IsPatternExpr, scope: Scope, evaluate: EvaluateExpr): Result<Value, InterpretTuffError> {
  return evaluate(source, expr.operand, scope).map((operand) => booleanValue(matchesPattern(expr.pattern, operand, scope.typeArgs)));
}
