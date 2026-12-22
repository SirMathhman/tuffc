/** The type named after "is": a sized integer such as U8, Bool, or an array of a type with a length. */
export enum TypeKind {
  Sized = "sized",
  Bool = "bool",
  Array = "array",
  Struct = "struct",
  Ref = "ref",
  Union = "union",
  Param = "param",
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
 * A union written A | B | ...: a value of one of the members. Each member is a sized type, Bool, or a
 * struct, so a union holds numbers, booleans, and structs, and never a reference or array.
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

/**
 * A type parameter, such as T in struct Box<T>. It appears only in the fields of a generic struct's
 * declaration: every use of the struct replaces it with the type argument, so no check or run sees it.
 */
export interface ParamType {
  readonly kind: TypeKind.Param;
  readonly name: string;
}

/**
 * A struct declared with "struct". id is where its name is declared, so two declarations never share one.
 * A generic struct lists its params. A use such as Box<U8> is an instance: args holds its type
 * arguments, and template is the generic struct it was made from.
 */
export interface StructType {
  readonly kind: TypeKind.Struct;
  readonly name: string;
  readonly id: number;
  readonly params: readonly string[];
  readonly args: readonly TypeExpr[];
  readonly template?: StructType;
  readonly fields: readonly FieldDecl[];
  /** The placeholder of a fn without a return type holds the struct its body gives. The checker sets it, once per parse. */
  resolution?: StructType;
}

export type TypeExpr = SizedType | BoolType | ArrayType | StructType | RefType | UnionType | ParamType;
