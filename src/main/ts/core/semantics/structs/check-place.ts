// The static rules for assigning to a part of a value: NAME followed by [index] and .field steps.
import { intoProblem } from "../types/type-test.ts";
import { FILES, InterpretTuffReason, interpretError, type InterpretTuffError, echoInput } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { indexesOf } from "../../syntax/base/access.ts";
import type { Accessor, AssignElementStatement, Expr, FieldDecl } from "../../syntax/base/ast.ts";
import { receiverWrite, sharedWrite } from "../calls/call-errors.ts";
import { lengthMismatch, typeMismatch } from "../arrays/kind-lengths.ts";
import { provenPath } from "./proven-path.ts";
import { variableKind } from "../calls/signature/signature.ts";
import { mutableKey } from "../calls/signature/name-keys.ts";
import { isQuery } from "../state/query.ts";
import { type InferKind, type NameKinds } from "../calls/signature/signature.ts";
import { assignableKinds, aKind, isArrayKind, isRefKind, isStructKind, kindName, ValueKind, type Kind } from "../types/base/kinds.ts";
import { kindOfType } from "../types/type-test.ts";
import { checkFieldValue, reachesPrivate } from "./check-struct.ts";
import { findField, privateField } from "../arrays/field-cell.ts";
import { eachResult } from "../../diagnostics/result-loops.ts";

/** Checks that each index whose kind is known is a number. */
export function checkIndexKinds(
  source: string,
  indexes: readonly Expr[],
  kinds: NameKinds,
  inferKind: InferKind,
): Result<undefined, InterpretTuffError> {
  return eachResult(indexes, (index) => inferKind(source, index, kinds).andThen((indexKind) => {
    if (indexKind !== undefined && indexKind !== ValueKind.Number && indexKind !== ValueKind.USize) {
      return err(
        typeMismatch(
          source,
          `the index is ${aKind(indexKind)}, but a number is required`,
          "an array index must be a number, and this one is not.",
          "use a number as the index, such as a[0] or a[i + 1].",
        ),
      );
    }

    return ok(undefined);
  })).map(() => undefined);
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

  return findField(FILES.check, source, kind, step.field).andThen(({ field }) => {
    if (field.hidden === true && !reachesPrivate(kind, kinds)) return err(privateField(FILES.check, source, field.name));

    const stuck = frozen ?? (field.mutable ? undefined : field.name);
    const inner = kindOfType(field.type);
    if (rest.length > 0) return placeAt(source, inner, rest, kinds, stuck);

    return stuck === undefined ? ok({ kind: inner, field }) : err(frozenField(source, stuck));
  });
}

/** How a part is reached for writing: through a &mut reference or a mut name, through a shared reference, or through a name not mut. */
export enum Access {
  Mut,
  Shared,
  Unmut,
}

/**
 * The access to the part a path reaches. The last reference passed through decides, as in the run: a name that is not mut and
 * holds no reference can be written only through a &mut reference reached on the path. A kind that is not known yet is left to the run.
 */
export function writeAccess(name: string, root: Kind | undefined, path: readonly Accessor[], kinds: NameKinds): Access {
  if (root === undefined) return Access.Mut;

  let access = accessOfReference(root, name, kinds);
  let kind: Kind | undefined = root;
  for (const step of path) {
    while (kind !== undefined && isRefKind(kind)) {
      access = kind.writable ? Access.Mut : Access.Shared;
      kind = kind.referent;
    }
    if (kind === undefined) return access;
    if ("index" in step) {
      kind = isArrayKind(kind) ? kind.element : undefined;
    } else {
      const found = findField(FILES.check, "", kind, step.field);
      kind = found.match((foundValue) => kindOfType(foundValue.field.type), () => undefined);
    }
  }

  return access;
}

/** The access of a name's own value: a reference gives its own writability, and a name without mut gives none. */
function accessOfReference(root: Kind, name: string, kinds: NameKinds): Access {
  if (isRefKind(root)) return root.writable ? Access.Mut : Access.Shared;

  return kinds.has(mutableKey(name)) ? Access.Mut : Access.Unmut;
}

/** The error for writing a part of a name that is not mut and holds no reference, with the words the run uses. */
function unmutPart(source: string, name: string, kind: Kind | undefined): InterpretTuffError {
  const part = kind !== undefined && isStructKind(kind) ? "field" : "element";

  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    FILES.check,
    echoInput(source),
    `"${echoInput(name)}" was declared without mut, so its ${part}s cannot be assigned`,
    "a name declared without mut cannot have its parts assigned, and nothing reached through it can change.",
    `declare it as let mut ${echoInput(name)} = ...; to allow ${part} assignment.`,
  );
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

  return checkIndexKinds(source, indexesOf(stmt.path), kinds, inferKind).andThen(() => {
    return placeAt(source, variableKind(kinds, stmt.name), stmt.path, kinds).andThen((place) => {
      // The borrow check re-infers kinds without the mut marks, and the check before it has already decided every write.
      const access = isQuery() ? Access.Mut : writeAccess(stmt.name, variableKind(kinds, stmt.name), stmt.path, kinds);
      if (access === Access.Shared) return err(sharedWrite(source, stmt.name));
      if (access === Access.Unmut) return err(unmutPart(source, stmt.name, variableKind(kinds, stmt.name)));

      return provenPath(source, stmt.name, variableKind(kinds, stmt.name), stmt.path, kinds).andThen(() => {
        const { kind, field } = place;
        const value = inferKind(source, stmt.value, kinds);
        return value.andThen((valueValue) => {
          if (field !== undefined) return checkFieldValue(source, field, stmt.value, valueValue);

          const taken = intoProblem(source, stmt.value, kind, valueValue, assignableKinds, () =>
            kind === undefined || valueValue === undefined
              ? undefined
              : typeMismatch(
                source,
                `an element of ${stmt.name} holds ${aKind(kind)}, but the new value is ${aKind(valueValue)}`,
                "an element keeps the type of its array, so the new value must have that type.",
                `assign a value of type ${kindName(kind)}, so the element keeps its type.`,
              ),
          );
          if (taken !== undefined) return err(taken);

          const lengths = lengthMismatch(source, `an element of ${stmt.name}`, kind, valueValue);
          if (lengths !== undefined) return err(lengths);

          return ok(undefined);
        });
      });
    });
  });
}
