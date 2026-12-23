import { FILES, InterpretTuffReason, interpretError, type InterpretTuffError, echoInput } from "../../../diagnostics/diagnostic.ts";
import { aKind, isUnionKind, ValueKind, type Kind } from "../../types/base/kinds.ts";

/** The kinds a program may end with: each is written as a single JavaScript number (a boolean or char as 1/0 or its code). */
const EXIT_KINDS: ReadonlySet<ValueKind> = new Set<ValueKind>([ValueKind.Number, ValueKind.Boolean, ValueKind.Char, ValueKind.Void, ValueKind.U8, ValueKind.U16, ValueKind.U32, ValueKind.I8, ValueKind.I16, ValueKind.I32]);

/** The kinds of 64 bits, whose values a number holds only within the safe integer range. */
const WIDE_KINDS: ReadonlySet<ValueKind> = new Set<ValueKind>([ValueKind.U64, ValueKind.I64, ValueKind.USize, ValueKind.ISize]);

/**
 * The problem with the kind a program ends with, since the run gives a number for it. A union is checked member by member, and
 * undefined is returned for a kind that every number or boolean is written as a number from.
 */
export function exitProblem(source: string, kind: Kind | undefined): InterpretTuffError | undefined {
  if (kind === undefined) {
    return interpretError(
      InterpretTuffReason.TypeMismatch,
      FILES.check,
      echoInput(source),
      "the program ends with a value whose type is not known before running",
      "a program returns a number or a boolean, and tuffc must know its type before the run to write it as one.",
      "declare the type of the value the program ends with, such as let x : I32 = ..., so it returns a number or a boolean.",
    );
  }
  if (typeof kind === "string" && EXIT_KINDS.has(kind)) return undefined;
  if (typeof kind === "string" && WIDE_KINDS.has(kind)) {
    return interpretError(
      InterpretTuffReason.TooLarge,
      FILES.check,
      echoInput(source),
      `the program ends with ${aKind(kind)}, which a number holds only within ±${Number.MAX_SAFE_INTEGER}`,
      "a program returns a number, which holds only the safe integer range exactly, and a value of this type may lie outside it.",
      "end the program with a value of at most 32 bits, such as an I32, or with a comparison, such as if (x == 0USize) 1 else 0.",
    );
  }
  if (isUnionKind(kind)) return kind.members.map((member) => exitProblem(source, member)).find((problem) => problem !== undefined);

  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `the program ends with ${aKind(kind)}, but a number or boolean is returned`,
    "a program returns a single number or boolean, and an array, a struct, a reference, or a fn is neither.",
    "end the program with one, such as an element or a field of the value.",
  );
}
