// The static rules for references: making one, reading through it, and writing through it.
import { intoProblem } from "../types/type-test.ts";
import { FILES, InterpretTuffReason, interpretError, type InterpretTuffError, echoInput } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { lengthMismatch, referentOf, typeMismatch } from "../arrays/kind-lengths.ts";
import { resolveName } from "../functions/functions.ts";
import { type InferKind, type NameKinds } from "../calls/signature/signature.ts";
import { isQuery, recordKind } from "../state/query.ts";
import { misuse } from "../state/scope.ts";
import { Access, checkIndexKinds, writeAccess } from "../structs/check-place.ts";
import { mutableKey } from "../calls/signature/name-keys.ts";
import { rangeProblem } from "../calls/refinement/index-proof.ts";
import { provenPath } from "../structs/proven-path.ts";
import { assignableKinds, aKind, isArrayKind, isParamKind, isRefKind, isScalarKind, isUnionKind, kindName, movesOnRead, type Kind, sliceKind } from "../types/base/kinds.ts";
import type { AssignDerefStatement, DerefExpr, RefExpr } from "../../syntax/base/ast.ts";
import { placeText } from "../../syntax/base/access.ts";
import { isReceiverName } from "../../syntax/nodes/ast-kinds.ts";

/** What a * chain reaches: its kind, and whether the last reference passed through is &mut. */
interface Reached {
  readonly kind: Kind | undefined;
  readonly writable: boolean;
}

/** Follows levels of * from a kind, or gives undefined when some level is not known to be a reference. */
function reach(kind: Kind | undefined, levels: number): Reached | undefined {
  let current = kind;
  let writable = false;
  for (let level = 0; level < levels; level++) {
    if (current === undefined || !isRefKind(current)) return undefined;

    writable = current.writable;
    current = current.referent;
  }

  return { kind: current, writable };
}

/**
 * The kind a * chain reaches, as in Rust: each * passes through a reference, and the value reached is copied, so it must be
 * a copy type. A chain whose kind is not known yet is left to the run.
 */
export function inferDeref(
  source: string,
  expr: DerefExpr,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<Kind | undefined, InterpretTuffError> {
  return inferKind(source, expr.operand, kinds).andThen((operand) => {
    let current = operand;
    for (let level = 0; level < expr.levels && current !== undefined; level++) {
      if (!isRefKind(current)) return err(notReference(source, expr));

      current = current.referent;
    }

    if (current !== undefined && isParamKind(current) && current.object === true) return err(derefObject(source, current.param));
    if (current !== undefined && (movesOnRead(current) || (isRefKind(current) && current.writable === true))) {
      return err(movesOutOfReference(source, expr, current));
    }

    return ok(current);
  });
}

/** The error for a &mut borrow of a place that is not mut and is not reached through a &mut reference. */
function unmutBorrow(source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    FILES.check,
    echoInput(source),
    `"${echoInput(name)}" is not mut and does not reach this place through a &mut reference, so it cannot be borrowed with &mut`,
    "a &mut reference needs a place that may be written, and this name is not mut and is not reached through a &mut reference.",
    `declare it as let mut ${echoInput(name)} = ...; to allow &mut ${echoInput(name)}.`,
  );
}

/** The error for a * on a value that is not a reference, such as a number. */
function notReference(source: string, expr: DerefExpr): InterpretTuffError {
  const name = echoInput(placeText(expr.operand));

  return interpretError(
    InterpretTuffReason.ReferenceMisuse,
    FILES.check,
    echoInput(source),
    `* is applied to "${name}", which is not a reference`,
    "* reads the value that a reference points to, and this value is not a reference.",
    `remove the * from ${name}, or make ${name} a reference with &.`,
  );
}

/** The error for a * that would move a value which is not copy out of its reference. */
function movesOutOfReference(source: string, expr: DerefExpr, kind: Kind): InterpretTuffError {
  const name = echoInput(placeText(expr.operand));

  return interpretError(
    InterpretTuffReason.ReferenceMisuse,
    FILES.check,
    echoInput(source),
    `* on "${name}" would move ${aKind(kind)} out of a reference`,
    "a value that is not copy cannot be read through a reference, since the reference would lose it.",
    `read one of its parts instead, or borrow it with & instead of reading it through *.`,
  );
}

/** The error for *object, which would copy a value whose size is not known. */
function derefObject(source: string, contract: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `* reads through a ${echoInput(contract)} contract object`,
    "a contract object refers to some type that satisfies the contract, and which type is not known, so it has no value to read.",
    "call a method of the contract on the object instead, such as object.size().",
  );
}

/** The kind of whatever a * chain reaches, a struct included, which only a field of it can be read from. */
export function inferReached(
  source: string,
  expr: DerefExpr,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<Kind | undefined, InterpretTuffError> {
  return inferKind(source, expr.operand, kinds).andThen((operand) => {
    let current = operand;
    for (let level = 0; level < expr.levels && current !== undefined; level++) {
      if (!isRefKind(current)) return err(notReference(source, expr));

      current = current.referent;
    }

    recordKind(expr, current);

    return ok(current);
  });
}

/** Checks *TARGET = value without running it: the last reference is &mut, and the value fits what it points to. */
export function checkAssignDeref(
  source: string,
  stmt: AssignDerefStatement,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<undefined, InterpretTuffError> {
  const target = inferKind(source, stmt.target, kinds);
  return target.andThen((targetValue) => {
    const value = inferKind(source, stmt.value, kinds);
    return value.andThen((valueValue) => {
      const reached = reach(targetValue, stmt.levels);
      if (reached === undefined) return ok(undefined);

      const name = echoInput(placeText(stmt.target));
      const through = `the value reached through ${echoInput("*".repeat(stmt.levels))}${name}`;
      if (!reached.writable) {
        return err(
          interpretError(
            InterpretTuffReason.ImmutableAssignment,
            FILES.check,
            echoInput(source),
            `the * chain on "${name}" reaches a shared reference, which cannot be written through`,
            "a shared reference in the chain forbids writes through it.",
            `bind the shared reference in this chain with &mut instead of &, so the write is allowed.`,
          ),
        );
      }

      // An array or struct cannot be written as a whole, and only a reference replaces a reference.
      const place = reached.kind;
      const given = valueValue;
      if (place === undefined || given === undefined) return ok(undefined);
      if (movesOnRead(place)) {
        return err(
          misuse(
            FILES.check,
            source,
            `the * chain on "${name}" reaches ${aKind(place)}, which is not copy and cannot be written through *`,
            "a value that is not copy is owned by its name, so a write through a reference would take the owner's value.",
            `write one of its parts instead, such as ${name}.x = ... or ${name}[0] = ..., or make the struct copy.`,
          ),
        );
      }

      const taken = intoProblem(source, stmt.value, place, given, assignableKinds, () =>
        typeMismatch(source, `${through} holds ${aKind(place)}, but the new value is ${aKind(given)}`, "the place holds one type, and the new value has another.", `assign a value of type ${kindName(place)}, or declare a new name with let.`),
      );
      if (taken !== undefined) return err(taken);

      const lengths = lengthMismatch(source, through, place, given);
      return lengths === undefined ? ok(undefined) : err(lengths);
    });
  });
}

/** The kind of &[mut] NAME[index]...[start..end]: a reference to a slice of the array the indexes reach. */
function sliceRef(source: string, expr: RefExpr, held: Kind | undefined): Result<Kind | undefined, InterpretTuffError> {
  let kind = referentOf(held);
  for (let step = 0; step < expr.indexes.length && kind !== undefined && isArrayKind(kind); step++) kind = referentOf(kind.element);
  if (kind === undefined) return ok(undefined);
  if (!isArrayKind(kind)) {
    return err(typeMismatch(source, `a range of "${echoInput(expr.name)}" needs an array, but the value is ${aKind(kind)}`, "a slice is part of an array, and this value is not one.", "take a range of an array, such as let a = [1, 2, 3]; &a[0..2]."));
  }

  return ok({ referent: sliceKind(kind), writable: expr.writable });
}

/** The kind of &[mut] NAME[index]...: a reference to the name's kind, or to the element the indexes reach. */
export function inferRef(
  source: string,
  expr: RefExpr,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<Kind | undefined, InterpretTuffError> {
  return resolveName(source, kinds, expr.name).andThen((found) => {
    const ends = [expr.range?.start, expr.range?.end].filter((end) => end !== undefined);
    const indexes = checkIndexKinds(source, [...expr.indexes, ...ends], kinds, inferKind);
    return indexes.andThen(() => {
      return provenPath(source, expr.name, found, expr.indexes.map((index) => ({ index })), kinds).andThen((reached) => {
        if (expr.range !== undefined) {
          const problem = rangeProblem(source, referentOf(reached), expr.indexes.length === 0 ? expr.name : undefined, expr.range, kinds);
          if (problem !== undefined) return err(problem);
        }

        // A write through &mut could change the member of a union name, which an is test narrowed, so a union name is borrowed only with &.
        if (expr.writable && expr.indexes.length === 0 && expr.range === undefined && found !== undefined && isUnionKind(found)) {
          return err(
            interpretError(
              InterpretTuffReason.ReferenceMisuse,
              FILES.check,
              echoInput(source),
              `"${echoInput(expr.name)}" has the union ${kindName(found)}, which cannot be borrowed with &mut`,
              "a write through a &mut reference could change the member of the union, after an is test had fixed it.",
              `borrow it with & instead, such as &${echoInput(expr.name)}, or give ${echoInput(expr.name)} one type when it needs &mut.`,
            ),
          );
        }

        // A &mut of a name needs the name to be mut, unless it is a receiver, which is reborrowed. A path needs a place that may be written.
        // The borrow check re-infers kinds without the mut marks, and the check before it has already decided every borrow.
        const borrowsName = expr.indexes.length === 0 && !isReceiverName(expr.name) && !kinds.has(mutableKey(expr.name));
        const unwritable = borrowsName || writeAccess(expr.name, found, expr.indexes.map((index) => ({ index })), kinds) === Access.Unmut;
        if (!isQuery() && expr.writable && unwritable) return err(unmutBorrow(source, expr.name));
        if (expr.range !== undefined) return sliceRef(source, expr, found);

        // A receiver that already is a reference is reborrowed: &T.this is that same reference, not a reference to it.
        const held = found;
        if (isReceiverName(expr.name) && expr.indexes.length === 0 && held !== undefined && isRefKind(held)) {
          if (expr.writable && !held.writable) {
            return err(
              interpretError(
                InterpretTuffReason.ReferenceMisuse,
                FILES.check,
                echoInput(source),
                `"${echoInput(expr.name)}" is a shared reference, so it cannot be borrowed with &mut`,
                "a &mut borrow needs a mutable reference, and this receiver is a shared one.",
                `declare the receiver as &mut ${echoInput(expr.name)} in the fn, or borrow it with &.`,
              ),
            );
          }

          return ok(held);
        }

        let referent = found;
        for (let step = 0; step < expr.indexes.length; step++) {
          const indexed = referentOf(referent);
          if (indexed !== undefined && !isArrayKind(indexed)) {
            return err(
              typeMismatch(source, `[] needs an array, but the value indexed is ${aKind(indexed)}`, "only an array can be indexed, and this value is not one.", "index an array, such as let a = [1, 2]; &a[0]."),
            );
          }

          referent = indexed?.element;
        }

        return ok({ referent, writable: expr.writable });
      });
    });
  });
}
