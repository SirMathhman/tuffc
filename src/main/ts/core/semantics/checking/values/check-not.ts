// The check of !VALUE: the value must be a boolean, and not a reference to one.
import { FILES, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { typeMismatch } from "../../arrays/kind-lengths.ts";
import { misuse } from "../../state/scope.ts";
import { aKind, isRefKind, isUnionKind, ValueKind, type Kind, type RefKind } from "../../types/base/kinds.ts";

/** The error for a ! of a value that is not a boolean, which the checker refuses before the run, or none for a boolean or an unknown value. */
export function notProblem(source: string, value: Kind | undefined): InterpretTuffError | undefined {
  if (value === undefined || value === ValueKind.Boolean) return undefined;
  if (isRefKind(value)) return notBooleanReference(source, value);
  if (isUnionKind(value)) {
    return typeMismatch(
      source,
      `! is used with ${aKind(value)}, where a boolean is required`,
      "a union value may hold any one of its members, so ! cannot know which type to use.",
      "test the value with is inside an if first, such as if (x is Bool) !x else false.",
    );
  }

  return typeMismatch(source, `! is used with ${aKind(value)}, where a boolean is required`, "! inverts a boolean, and this value is not one.", "use ! on a boolean, such as !true or !(1 < 2).");
}

/** The error for a ! on a reference: a reference is not a boolean, so the value must be read with * first. */
function notBooleanReference(source: string, kind: RefKind): InterpretTuffError {
  return misuse(FILES.check, source, `! is used with ${aKind(kind)}, where a boolean is required`, "a ! reads a boolean, and a reference is not one.", "read the value it refers to with *, such as !*r.");
}
