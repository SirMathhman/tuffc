/** The type named after "is": a sized integer such as U8, Bool, or an array of a type with a length. */
export enum TypeKind {
  Sized = "sized",
  Bool = "bool",
  Array = "array",
  Struct = "struct",
  Ref = "ref",
  Union = "union",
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

/**
 * A union written A | B | ...: a value of one of the members. Each member is a sized type or Bool,
 * so a union holds numbers and booleans and never a reference, array, or struct.
 */
export interface UnionType {
  readonly kind: TypeKind.Union;
  readonly members: readonly TypeExpr[];
}

/** One field of a struct. Only a mut field can be assigned. */
export interface FieldDecl {
  readonly name: string;
  readonly type: TypeExpr;
  readonly mutable: boolean;
}

/** A struct declared with "struct". id is where its name is declared, so two declarations never share one. */
export interface StructType {
  readonly kind: TypeKind.Struct;
  readonly name: string;
  readonly id: number;
  readonly fields: readonly FieldDecl[];
}

export type TypeExpr = SizedType | BoolType | ArrayType | StructType | RefType | UnionType;
