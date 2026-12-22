import type { Operator } from "./tokenize.ts";

/** The kind of each statement. Each member's value is the kind's name. */
export enum StatementKind {
  Let = "let",
  Assign = "assign",
  Expression = "expression",
  Block = "block",
  LetRef = "let-ref",
  AssignDeref = "assign-deref",
  If = "if",
  While = "while",
}

/** The kind of each expression. Each member's value is the kind's name. */
export enum ExprKind {
  Deref = "deref",
  Literal = "literal",
  Boolean = "boolean",
  Identifier = "identifier",
  Binary = "binary",
  Not = "not",
  Block = "block",
  If = "if",
}

export interface LetStatement {
  readonly kind: StatementKind.Let;
  readonly name: string;
  readonly mutable: boolean;
  readonly value: Expr;
}

export interface AssignStatement {
  readonly kind: StatementKind.Assign;
  readonly name: string;
  readonly value: Expr;
}

export interface ExpressionStatement {
  readonly kind: StatementKind.Expression;
  readonly value: Expr;
}

export interface BlockStatement {
  readonly kind: StatementKind.Block;
  readonly statements: readonly Statement[];
}

/** let NAME = &[mut] TARGET ; binds NAME to a reference to TARGET. */
export interface LetRefStatement {
  readonly kind: StatementKind.LetRef;
  readonly name: string;
  readonly mutable: boolean;
  readonly target: string;
  readonly writable: boolean;
}

/** *NAME = expression ; writes through the reference NAME. levels counts the * marks. */
export interface AssignDerefStatement {
  readonly kind: StatementKind.AssignDeref;
  readonly name: string;
  readonly levels: number;
  readonly value: Expr;
}

/**
 * if (condition) branch [else branch] as a statement. Each branch is a list of
 * statements, which runs in its own scope. A statement if has no value.
 */
export interface IfStatement {
  readonly kind: StatementKind.If;
  readonly condition: Expr;
  readonly thenBranch: readonly Statement[];
  readonly elseBranch: readonly Statement[] | undefined;
}

/** while (condition) { statements }. The body runs in its own scope each time, and a while has no value. */
export interface WhileStatement {
  readonly kind: StatementKind.While;
  readonly condition: Expr;
  readonly body: readonly Statement[];
}

// eslint-disable-next-line functional/type-declaration-immutability -- the statement lists are built once by the parser and never mutated
export type Statement =
  | LetStatement
  | AssignStatement
  | ExpressionStatement
  | BlockStatement
  | LetRefStatement
  | AssignDerefStatement
  | IfStatement
  | WhileStatement;

/** *NAME reads the value that the reference NAME points to. **NAME follows two references. levels counts the * marks. */
export interface DerefExpr {
  readonly kind: ExprKind.Deref;
  readonly name: string;
  readonly levels: number;
}

export interface LiteralExpr {
  readonly kind: ExprKind.Literal;
  readonly value: bigint;
}

/** true or false. */
export interface BooleanExpr {
  readonly kind: ExprKind.Boolean;
  readonly value: boolean;
}

export interface IdentifierExpr {
  readonly kind: ExprKind.Identifier;
  readonly name: string;
}

export interface BinaryExpr {
  readonly kind: ExprKind.Binary;
  readonly op: Operator;
  readonly left: Expr;
  readonly right: Expr;
}

/** !operand. */
export interface NotExpr {
  readonly kind: ExprKind.Not;
  readonly operand: Expr;
}

// eslint-disable-next-line functional/type-declaration-immutability -- the statements of a block are built once by the parser and never mutated
export interface BlockExpr {
  readonly kind: ExprKind.Block;
  readonly statements: readonly Statement[];
  readonly result: Expr;
}

/** if (condition) thenBranch else elseBranch. Only the branch the condition selects is run. */
export interface IfExpr {
  readonly kind: ExprKind.If;
  readonly condition: Expr;
  readonly thenBranch: Expr;
  readonly elseBranch: Expr;
}

// eslint-disable-next-line functional/type-declaration-immutability -- the expression tree is built once by the parser and never mutated
export type Expr =
  | LiteralExpr
  | BooleanExpr
  | IdentifierExpr
  | DerefExpr
  | BinaryExpr
  | NotExpr
  | BlockExpr
  | IfExpr;

/** A sequence of statements and the final expression that ends it, if any. */
// eslint-disable-next-line functional/type-declaration-immutability -- the body lists are built once by the parser and never mutated
export interface Body {
  readonly statements: readonly Statement[];
  /** Absent when the sequence ends in a statement. */
  readonly result: Expr | undefined;
}

