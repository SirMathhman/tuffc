import { TypeKind } from "../ast-kinds.ts";

// The type nodes that refer to no other type, moved out of ast.ts so it stays under the file limit. ast.ts re-exports them.

/** The comparison a refinement makes between a value and its literal, such as != in I32 != 0. Each member is the comparison's text. */
export enum Relation {
  Equal = "==",
  NotEqual = "!=",
  Less = "<",
  LessEqual = "<=",
  Greater = ">",
  GreaterEqual = ">=",
}

/** A refinement, such as != 0 in I32 != 0: the values of the type that satisfy the comparison with the literal. */
export interface Refinement {
  readonly relation: Relation;
  readonly value: bigint;
}

export interface SizedType {
  readonly kind: TypeKind.Sized;
  /** The suffix that names the sized type, such as U8. */
  readonly suffix: string;
  /** The comparison that the values of the type satisfy, such as != 0. Undefined for the plain type. */
  readonly refinement?: Refinement;
}

export interface BoolType {
  readonly kind: TypeKind.Bool;
}

/** Char: one byte of text. It is compared, but it is not a number. */
export interface CharType {
  readonly kind: TypeKind.Char;
}

/** The return type of a fn that gives no value: its call is only ever a statement. */
export interface VoidType {
  readonly kind: TypeKind.Void;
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
