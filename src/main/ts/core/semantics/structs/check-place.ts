// The static rules for assigning to a part of a value: NAME followed by [index] and .field steps.
import { FILES, InterpretTuffReason, interpretError, type InterpretTuffError, echoInput } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { indexesOf } from "../../syntax/base/access.ts";
import type { Accessor, AssignElementStatement, Expr, FieldDecl } from "../../syntax/base/ast.ts";
import { receiverWrite, sharedWrite } from "../calls/call-errors.ts";
import { lengthMismatch, typeMismatch } from "../arrays/kind-lengths.ts";
import { provenPath } from "./index-proof.ts";
import { variableKind } from "../calls/signature/signature.ts";
import { type InferKind, type NameKinds } from "../calls/signature/signature.ts";
import { compatibleKinds, aKind, isArrayKind, isRefKind, kindName, ValueKind, type Kind } from "../types/base/kinds.ts";
import { kindOfType } from "../types/type-test.ts";
import { checkFieldValue, reachesPrivate } from "./check-struct.ts";
import { findField, privateField } from "../arrays/field-cell.ts";

/** Checks that each index whose kind is known is a number. */
export function checkIndexKinds(
  source: string,
  indexes: readonly Expr[],
  kinds: NameKinds,
  inferKind: InferKind,
): Result<undefined, InterpretTuffError> {
  for (const index of indexes) {
    const indexKind = inferKind(source, index, kinds);
    if (!indexKind.ok) return indexKind;
    if (indexKind.value !== undefined && indexKind.value !== ValueKind.Number && indexKind.value !== ValueKind.USize) {
      return err(
        typeMismatch(
          source,
          `the index is ${aKind(indexKind.value)}, but a number is required`,
          "an array index must be a number, and this one is not.",
          "use a number as the index, such as a[0] or a[i + 1].",
        ),
      );
    }
  }

  return ok(undefined);
}

/** The part that a path reaches. kind is absent when it is not known before running, and field is set when the last step is a field. */
interface Place {
  readonly kind: Kind | undefined;
  readonly field?: FieldDecl;
}

/** Follows a path through a kind. Every field on the way must be mut, since the path is being written. */
function placeAt(
  source: string,
  kind: Kind | undefined,
  path: readonly Accessor[],
  kinds: NameKinds,
  frozen?: string,
): Result<Place, InterpretTuffError> {
  const [step, ...rest] = path;
  // Past a kind that is not known, the run checks the rest.
  if (kind === undefined) return ok({ kind });
  if (step === undefined) return frozen === undefined ? ok({ kind }) : err(frozenField(source, frozen));
  // A step into a reference applies to what it points to.
  if (isRefKind(kind)) return placeAt(source, kind.referent, path, kinds);

  if ("index" in step) {
    if (!isArrayKind(kind)) {
      return err(
        typeMismatch(source, `[] needs an array, but the value indexed is ${aKind(kind)}`, "only an array can be indexed, and this value is not one.", "index an array, such as let mut a = [1, 2]; a[0] = 3;."),
      );
    }

    return placeAt(source, kind.element, rest, kinds, frozen);
  }

  if (step.field === "length" && isArrayKind(kind)) return err(readOnlyLength(source));

  const found = findField(FILES.check, source, kind, step.field);
  if (!found.ok) return found;

  const { field } = found.value;
  if (field.hidden === true && !reachesPrivate(kind, kinds)) return err(privateField(FILES.check, source, field.name));

  const stuck = frozen ?? (field.mutable ? undefined : field.name);
  const inner = kindOfType(field.type);
  if (rest.length > 0) return placeAt(source, inner, rest, kinds, stuck);

  return stuck === undefined ? ok({ kind: inner, field }) : err(frozenField(source, stuck));
}

/** The error for writing an array's length, which is read as a field but is part of its type. */
function readOnlyLength(source: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    FILES.check,
    echoInput(source),
    "the length of an array is read-only, so it cannot be assigned",
    "an array keeps the number of elements it was made with, and .length only reads that number.",
    "assign the elements instead, such as a[0] = 1;, or give the name a new array of the length you need.",
  );
}

/** The error for writing a field that is not mut. */
function frozenField(source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    FILES.check,
    echoInput(source),
    `the field "${echoInput(name)}" was declared without mut, so nothing in it can be assigned`,
    "a field declared without mut is set once, and assigning to it or to a part of it is refused.",
    `declare the field as mut ${echoInput(name)} in its struct to allow assignment.`,
  );
}

/**
 * Checks NAME[index].field... = value without running it. Each index must be a number, the
 * path must exist in the name's kind, and the value must fit the part it reaches. Each part
 * is checked only when its kind is known.
 */
export function checkAssignElement(
  source: string,
  stmt: AssignElementStatement,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<undefined, InterpretTuffError> {
  const held = variableKind(kinds, stmt.name);
  if (stmt.name.endsWith(".this") && !(held !== undefined && isRefKind(held) && held.writable)) {
    return err(receiverWrite(source, stmt.name, held !== undefined && isRefKind(held)));
  }
  // A name that holds a shared reference to a struct, even through a let copy, cannot have the struct written. A shared
  // reference to a &mut reference is still written through, since the mutable reference below it is writable.
  if (held !== undefined && isRefKind(held) && !held.writable && held.referent !== undefined && !isRefKind(held.referent)) return err(sharedWrite(source, stmt.name));

  const indexes = checkIndexKinds(source, indexesOf(stmt.path), kinds, inferKind);
  if (!indexes.ok) return indexes;

  const place = placeAt(source, variableKind(kinds, stmt.name), stmt.path, kinds);
  if (!place.ok) return place;

  const reached = provenPath(source, stmt.name, variableKind(kinds, stmt.name), stmt.path, kinds);
  if (!reached.ok) return reached;

  const { kind, field } = place.value;
  const value = inferKind(source, stmt.value, kinds);
  if (!value.ok) return value;
  if (field !== undefined) return checkFieldValue(source, field, stmt.value, value.value);
  if (kind !== undefined && value.value !== undefined && !compatibleKinds(kind, value.value)) {
    return err(
      typeMismatch(
        source,
        `an element of ${stmt.name} holds ${aKind(kind)}, but the new value is ${aKind(value.value)}`,
        "an element keeps the type of its array, so the new value must have that type.",
        `assign a value of type ${kindName(kind)}, so the element keeps its type.`,
      ),
    );
  }

  const lengths = lengthMismatch(source, `an element of ${stmt.name}`, kind, value.value);
  if (lengths !== undefined) return err(lengths);

  return ok(undefined);
}
