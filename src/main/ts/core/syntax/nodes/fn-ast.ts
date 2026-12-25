import type { StatementKind } from "./ast-kinds.ts";
import type { TypeBoundOf } from "./contract-ast.ts";
import type { InferredType } from "./type-ast.ts";

// The nodes of fns and methods. Each takes the types of a type node and an expression node, so this file refers to neither.

/** One parameter of a fn: its name and the type its argument must have. */
export interface FnParamOf<Type> {
  readonly name: string;
  readonly type: Type;
  /** True for out name: the parameter is a public field of the struct its fn returns. */
  readonly out?: boolean;
}

/**
 * fn NAME(params) : returnType => body ; declares a function. The statements after it can
 * call it, but its own body cannot, since the name is added after the body is captured.
 */
export interface FnStatementOf<Type, Value> {
  readonly kind: StatementKind.Fn;
  readonly name: string;
  /** The type parameters, such as T in fn id<T>(x: T) : T. Empty for an ordinary function. */
  readonly typeParams: readonly string[];
  /** The bounds of the type parameters that have one, such as T : Int. */
  readonly typeBounds?: readonly TypeBoundOf<Type>[];
  readonly params: readonly FnParamOf<Type>[];
  readonly returnType: Type | InferredType;
  readonly body: Value;
  /** Set for the drop that "type NAME = BASE drop f;" declares: the owned type it drops, as its chain holds it. */
  readonly drops?: string;
  /** True for a fn without a return type, whose body ends in this: returnType is then the struct the name stands for. */
  /** Set for the fn of a method value, such as P::end. */
  readonly methodValue?: boolean;
  readonly thisResult?: boolean;
}

/**
 * out fn NAME(out PARAM : TYPE, ...) => body ; inside a fn body. Its return type is the type of the body, and its
 * params are written with out. It is a method of the struct the fn returns, called as NAME.NAME(...).
 */
export interface OutFnStatementOf<Type, Value> {
  /** True for a fn of a struct-fn that its methods call: a method that only they see. */
  readonly private?: boolean;
  /** True when the body ends in this, so returnType is the placeholder of the struct the method builds. */
  readonly thisResult?: boolean;
  readonly kind: StatementKind.OutFn;
  readonly name: string;
  /** The receiver, &NAME.this, &mut NAME.this, or NAME.this, when the out fn takes one. Its params are the rest. */
  readonly receiver?: FnParamOf<Type>;
  readonly params: readonly FnParamOf<Type>[];
  readonly body: Value;
  /** Declared with a return type, Void or &mut NAME.this: the body changes the out lets of its struct, through the caller's mut name. */
  readonly mutates?: boolean;
  /** The declared return type: Void, or a reference to the receiver's struct. Absent when the type is the body's. */
  readonly returnType?: Type;
}

/** A module, declared earlier, that a module's method reaches by calling its out fns. */
export interface ModuleTouch {
  /** The name or path that the method, or one it calls, writes the module by. */
  readonly name: string;
  /** The id of the module's struct, which every name of the module shares. */
  readonly id: number;
  /** True when a call that is reached changes the module. */
  readonly write: boolean;
  /** True when the method's own body names the module, so it binds that name. */
  readonly direct: boolean;
}

/** An out fn of a struct. Its body reads the struct's fields and its own params, and nothing else. */
export interface MethodDeclOf<Type, Value> {
  /** The other modules that a call of the method reaches. */
  readonly modules?: readonly ModuleTouch[];
  readonly name: string;
  readonly private?: boolean;
  readonly thisResult?: boolean;
  readonly receiver?: FnParamOf<Type>;
  readonly params: readonly FnParamOf<Type>[];
  readonly returnType: Type;
  readonly body: Value;
  /** Whether the method changes the fields of the struct it is called on. */
  readonly mutates?: boolean;
}
