// A let without an annotation whose value is a plain number takes the sized type that the assignments to it give it. The
// checker records that type on the let (see adoption.ts), and this file binds the names and adopts the types as it goes.
import { capturedKey } from "../calls/signature/name-keys.ts";
import { FILES, echoInput, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import type { LetStatement } from "../../syntax/base/ast.ts";
import { adoptableKind, adoptedKind, recordAdoption, type Adopted } from "../state/adoption.ts";
import { bindName } from "../functions/functions.ts";
import { variableKind } from "../calls/signature/signature.ts";
import { isPlainLet, type NameKind, type NameKinds } from "../calls/signature/signature.ts";
import { plainKey } from "../calls/signature/name-keys.ts";
import { typeMismatch } from "../arrays/kind-lengths.ts";
import { aKind, ValueKind, type Kind } from "../types/base/kinds.ts";

type Kinds = NameKinds;

/**
 * Binds a let without an annotation. A plain number takes the sized type its let has adopted, if any, and keeps its let under
 * plainKey, so that an assignment of a sized value can adopt the type.
 */
export function bindInferred(kinds: Kinds, stmt: LetStatement, kind: Kind | undefined): Map<string, NameKind> {
  if (kind !== ValueKind.Number) return captured(bindName(kinds, stmt.name, kind, stmt.out === true, stmt.mutable), stmt);

  const bound = captured(bindName(kinds, stmt.name, adoptedKind(stmt) ?? ValueKind.Number, stmt.out === true, stmt.mutable), stmt);
  return bound.set(plainKey(stmt.name), { let: stmt });
}

/**
 * The sized kind a plain-number name takes from the sized value assigned to it, recorded on its let. Undefined when the assignment
 * adopts nothing: the name is not a plain number, or the value is not sized. A let that already took another sized type is an error.
 */
export function adoptAssigned(source: string, name: string, kinds: Kinds, value: Kind | undefined): Result<Adopted | undefined, InterpretTuffError> {
  const sized = adoptableKind(value);
  const declared = kinds.get(plainKey(name));
  if (sized === undefined || variableKind(kinds, name) !== ValueKind.Number || !isPlainLet(declared)) return ok(undefined);

  const taken = recordAdoption(declared.let, sized);
  if (taken === undefined) return ok(sized);

  return err(
    typeMismatch(
      source,
      `${name} takes ${aKind(taken)} in one place and ${aKind(sized)} in another`,
      "a plain number takes one sized type, the first one assigned to it, and this assignment gives it another.",
      `give ${name} the same sized type everywhere it is assigned, such as ${name} = 1I32; in each place.`,
    ),
  );
}

/** The names with the let marked as a private field, when a method uses it. */
function captured(kinds: Map<string, NameKind>, stmt: LetStatement): Map<string, NameKind> {
  return stmt.captured === true ? kinds.set(capturedKey(stmt.name), undefined) : kinds;
}
