// Proves the indexes along a path of index and field steps, such as a.b[0][i], one step at a time.
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import type { Accessor } from "../../syntax/base/ast.ts";
import { referentOf } from "../arrays/kind-lengths.ts";
import { Bound, indexProblem } from "../calls/refinement/index-proof.ts";
import type { NameKinds } from "../calls/signature/signature.ts";
import { isArrayKind, type Kind } from "../types/base/kinds.ts";
import { fieldKind } from "./check-struct.ts";

/**
 * Proves each index step of a path, from a root name whose kind is rootKind, and gives the kind the path reaches. A step into a
 * struct field reaches that field's kind, and a step that reaches an unknown kind gives undefined, which the next index refuses.
 */
export function provenPath(source: string, rootName: string, rootKind: Kind | undefined, path: readonly Accessor[], kinds: NameKinds): Result<Kind | undefined, InterpretTuffError> {
  let kind = rootKind;
  let name: string | undefined = rootName;
  for (const step of path) {
    const target = referentOf(kind);
    if ("index" in step) {
      const problem = indexProblem(source, target, name, step.index, Bound.Below, kinds);
      if (problem !== undefined) return err(problem);

      kind = target !== undefined && isArrayKind(target) ? target.element : undefined;
    } else {
      const field = fieldKind(source, target, step.field, kinds);
      kind = field.ok ? field.value : undefined;
    }

    name = undefined;
  }

  return ok(kind);
}
