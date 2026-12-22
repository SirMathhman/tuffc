// A plain-number name takes the sized type of the first sized value assigned to it. The name keeps that type after the
// scope that assigned it: after a block, a loop, or an if, whose branches must agree on the type they give it.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import type { NameKinds } from "../functions.ts";
import { aKind, isSizedKind, sameKind, ValueKind, type Kind } from "../types/kinds.ts";

/** The sized kind a name took inside a scope, or undefined when the scope did not give it one. */
function sizedIn(kinds: NameKinds, name: string): ValueKind | undefined {
  const kind = kinds.get(name);
  return typeof kind === "string" && isSizedKind(kind) ? kind : undefined;
}

/** The sized kind a value of this kind adopts, or undefined when it adopts none. */
export function adoptable(kind: Kind | undefined): ValueKind | undefined {
  return typeof kind === "string" && isSizedKind(kind) ? kind : undefined;
}

/** The kinds after a scope that ran inside outer: a plain-number name that the scope gave a sized type takes that type. */
export function adoptedFrom(outer: NameKinds, inner: NameKinds): NameKinds {
  const next = new Map(outer);
  for (const [name, kind] of outer) {
    const sized = sizedIn(inner, name);
    if (kind === ValueKind.Number && sized !== undefined) next.set(name, sized);
  }

  return next;
}

/**
 * The kinds after an if, from the kinds at the end of each branch. A plain-number name that a branch gave a sized type takes
 * it, and the branches must not give it two different sized types.
 */
export function joinAdoptions(outer: NameKinds, branches: readonly NameKinds[]): Result<NameKinds, InterpretTuffError> {
  const next = new Map(outer);
  for (const [name, kind] of outer) {
    if (kind !== ValueKind.Number) continue;

    const sized = branches.map((branch) => sizedIn(branch, name)).filter((found): found is ValueKind => found !== undefined);
    const first = sized[0];
    if (first === undefined) continue;

    const other = sized.find((found) => !sameKind(found, first));
    if (other !== undefined) {
      return err(
        interpretError(
          InterpretTuffReason.TypeMismatch,
          FILES.check,
          echoInput(name),
          `${name} takes ${aKind(first)} in one branch of an if and ${aKind(other)} in the other`,
          "a plain number takes the sized type it is first given, and the branches of an if must give it the same one.",
          `give ${name} the same sized type in both branches, such as ${name} = 1I32; in each.`,
        ),
      );
    }

    next.set(name, first);
  }

  return ok(next);
}
