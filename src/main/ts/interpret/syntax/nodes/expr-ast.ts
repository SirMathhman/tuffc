import { ExprKind } from "../ast-kinds.ts";

// The expression nodes that refer to no other node. The rest refer to each other, so they stay in ast.ts, which re-exports these.

export interface LiteralExpr {
  readonly kind: ExprKind.Literal;
  readonly value: bigint;
  /** The suffix, such as U8 for 100U8, or "" for a plain number. */
  readonly suffix: string;
}

/** "hi": the UTF-8 bytes of the text. */
export interface TextExpr {
  readonly kind: ExprKind.Text;
  readonly bytes: readonly bigint[];
}

/** A bare this: a struct of the names visible in the nearest fn, or in the root scope outside any fn. */
export interface ThisScopeExpr {
  readonly kind: ExprKind.ThisScope;
  /** True when this is the result of a fn: the struct it returns holds only the out names. */
  readonly out?: boolean;
}

/** true or false. */
export interface BooleanExpr {
  readonly kind: ExprKind.Boolean;
  readonly value: boolean;
}

/** The value of a Void fn's body that ends in no expression. */
export interface VoidExpr {
  readonly kind: ExprKind.Void;
}

export interface IdentifierExpr {
  readonly kind: ExprKind.Identifier;
  readonly name: string;
  /** True when the name is a type alias in scope. An alias names a type, so it is not a value, unless a binding of the name exists. */
  readonly alias?: boolean;
  /** True for this.name: the name must be one of the names a bare this holds, so an outer name inside a fn is not read. */
  readonly local?: boolean;
}
