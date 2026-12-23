// Builds an array type from another, so a rebuilt type keeps what marks it, such as that it is text.
import { TypeKind, type ArrayType, type TypeExpr } from "../base/ast.ts";

/** What an array, as a type or as the kind of a value, says of itself besides its element and length. */
export interface ArrayMarks {
  readonly text?: boolean;
  readonly owned?: readonly string[];
}

/** How long an array type is: a number, a length parameter, or any length as a slice. */
export interface ArraySize {
  readonly length?: bigint;
  readonly lengthParam?: string;
  readonly slice?: boolean;
}

/** An array type of the element and size, marked as of is. */
export function arrayType(of: ArrayMarks, element: TypeExpr, size: ArraySize): ArrayType {
  return { kind: TypeKind.Array, element, length: 0n, ...size, text: of.text, owned: of.owned };
}
