/** The type named after "is": a sized integer such as U8, Bool, or an array of a type with a length. */
export enum TypeKind {
  Sized = "sized",
  Bool = "bool",
  Array = "array",
  Struct = "struct",
  Ref = "ref",
}

export interface SizedType {
  readonly kind: TypeKind.Sized;
  /** The suffix that names the sized type, such as U8. */
  readonly suffix: string;
}

export interface BoolType {
  readonly kind: TypeKind.Bool;
}

export interface ArrayType {
  readonly kind: TypeKind.Array;
  readonly element: TypeExpr;
  readonly length: bigint;
}

/** &T, or &mut T when writable: a reference to a value of the referent type. */
export interface RefType {
  readonly kind: TypeKind.Ref;
  readonly referent: TypeExpr;
  readonly writable: boolean;
}

/** One field of a struct. Only a mut field can be assigned. */
export interface FieldDecl {
  readonly name: string;
  readonly type: TypeExpr;
  readonly mutable: boolean;
}

/** A struct declared with "struct". id is where its name is declared, so two declarations never share one. */
// eslint-disable-next-line functional/type-declaration-immutability -- part of the parsed tree, which is built once and never mutated
export interface StructType {
  readonly kind: TypeKind.Struct;
  readonly name: string;
  readonly id: number;
  readonly fields: readonly FieldDecl[];
}

// eslint-disable-next-line functional/type-declaration-immutability -- part of the parsed tree, which is built once and never mutated
export type TypeExpr = SizedType | BoolType | ArrayType | StructType | RefType;
