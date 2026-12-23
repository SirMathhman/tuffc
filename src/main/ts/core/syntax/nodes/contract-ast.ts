import type { StatementKind } from "../ast-kinds.ts";

// The nodes of contracts. Each takes the type of a type node as Type, so this file refers to no other node. ast.ts fills it in.

/** One parameter of a contract method. */
export interface ContractParamOf<Type> {
  readonly name: string;
  readonly type: Type;
}

/** One method that a contract asks for. mutates is true when it takes &mut this. */
export interface ContractMethodOf<Type> {
  readonly name: string;
  readonly mutates: boolean;
  readonly params: readonly ContractParamOf<Type>[];
  readonly returnType: Type;
}

/** contract NAME<T, ...> { ... } with the type arguments given for it. A declaration has none. */
export interface ContractOf<Type> {
  /** Tells apart contracts of one name declared in different blocks. */
  readonly id: number;
  readonly name: string;
  readonly typeParams: readonly string[];
  readonly args: readonly Type[];
  readonly methods: readonly ContractMethodOf<Type>[];
}

/** A type parameter with a bound, such as L : USize or L : List<I32>. */
export interface TypeBoundOf<Type> {
  readonly name: string;
  readonly bound: string;
  /** The contract, when the bound names one. */
  readonly contract?: ContractOf<Type>;
}

/** type NAME satisfies CONTRACT; which the checker verifies once the methods of the struct are known. */
export interface SatisfiesStatementOf<Type, Struct> {
  readonly kind: StatementKind.Satisfies;
  readonly struct: Struct;
  readonly contract: ContractOf<Type>;
}
