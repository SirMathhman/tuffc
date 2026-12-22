import { TypeKind } from "../ast-kinds.ts";

// The type nodes that refer to no other type, moved out of ast.ts so it stays under the file limit. ast.ts re-exports them.

export interface SizedType {
  readonly kind: TypeKind.Sized;
  /** The suffix that names the sized type, such as U8. */
  readonly suffix: string;
}

export interface BoolType {
  readonly kind: TypeKind.Bool;
}

/** The return type of a fn that gives no value: its call is only ever a statement. */
export interface VoidType {
  readonly kind: TypeKind.Void;
}

/** A type parameter with a bound, such as L : USize. */
export interface TypeBound {
  readonly name: string;
  readonly bound: string;
}

/** A length given as a type argument, such as 3 in computeSum<I32, 3>(). */
export interface LengthType {
  readonly kind: TypeKind.Length;
  readonly length: bigint;
}

/** The return type of a method, which is written as the type of its body: it has no TypeExpr until the body is checked. */
export interface InferredType {
  readonly kind: TypeKind.Inferred;
}
