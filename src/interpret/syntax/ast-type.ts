/** The type named after "is": a sized integer such as U8, or an array of a type with a length. */
export enum TypeKind {
  Sized = "sized",
  Array = "array",
}

export interface SizedType {
  readonly kind: TypeKind.Sized;
  /** The suffix that names the sized type, such as U8. */
  readonly suffix: string;
}

export interface ArrayType {
  readonly kind: TypeKind.Array;
  readonly element: TypeExpr;
  readonly length: bigint;
}

export type TypeExpr = SizedType | ArrayType;
