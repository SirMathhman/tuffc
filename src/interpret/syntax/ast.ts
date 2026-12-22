/* eslint-disable functional/type-declaration-immutability -- the parsed tree is built once and never mutated; the rule's verdict on these recursive types changes with the order files are linted in */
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
  AssignElement = "assign-element",
  Fn = "fn",
}

/** The kind of each expression. Each member's value is the kind's name. */
export enum ExprKind {
  Deref = "deref",
  Literal = "literal",
  Boolean = "boolean",
  Identifier = "identifier",
  Binary = "binary",
  Not = "not",
  Is = "is",
  Block = "block",
  If = "if",
  Array = "array",
  Index = "index",
  Match = "match",
  Call = "call",
  Struct = "struct",
  Field = "field",
}

export interface LetStatement {
  readonly kind: StatementKind.Let;
  readonly name: string;
  readonly mutable: boolean;
  readonly value: Expr;
  /** The type after ":", when the let names one. */
  readonly annotation?: TypeExpr;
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

/**
 * let NAME = &[mut] TARGET[index]... ; binds NAME to a reference to TARGET, or to
 * one element of it when indexes are given.
 */
export interface LetRefStatement {
  readonly kind: StatementKind.LetRef;
  readonly name: string;
  readonly mutable: boolean;
  readonly target: string;
  readonly indexes: readonly Expr[];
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

/** One step into a value: [index] into an array, or .field into a struct. */
export interface IndexStep {
  readonly index: Expr;
}

export interface FieldStep {
  readonly field: string;
}

export type Accessor = IndexStep | FieldStep;

/** NAME followed by [index] and .field steps, = expression ; writes one part of NAME. The steps apply from the outside in. */
export interface AssignElementStatement {
  readonly kind: StatementKind.AssignElement;
  readonly name: string;
  readonly path: readonly Accessor[];
  readonly value: Expr;
}

/** while (condition) { statements }. The body runs in its own scope each time, and a while has no value. */
export interface WhileStatement {
  readonly kind: StatementKind.While;
  readonly condition: Expr;
  readonly body: readonly Statement[];
}

/** One parameter of a fn: its name and the type its argument must have. */
export interface FnParam {
  readonly name: string;
  readonly type: TypeExpr;
}

/**
 * fn NAME(params) : returnType => body ; declares a function. The statements after it can
 * call it, but its own body cannot, since the name is added after the body is captured.
 */
export interface FnStatement {
  readonly kind: StatementKind.Fn;
  readonly name: string;
  readonly params: readonly FnParam[];
  readonly returnType: TypeExpr;
  readonly body: Expr;
}

export type Statement =
  | LetStatement
  | AssignStatement
  | ExpressionStatement
  | BlockStatement
  | LetRefStatement
  | AssignDerefStatement
  | IfStatement
  | WhileStatement
  | AssignElementStatement
  | FnStatement;

/** *NAME reads the value that the reference NAME points to. **NAME follows two references. levels counts the * marks. */
export interface DerefExpr {
  readonly kind: ExprKind.Deref;
  readonly name: string;
  readonly levels: number;
}

import type { StructType, TypeExpr } from "./types/ast-type.ts";
export { TypeKind, type SizedType, type ArrayType, type StructType, type FieldDecl, type TypeExpr } from "./types/ast-type.ts";

/** operand is type: true when the operand has the type. Its type is boolean. */
export interface IsExpr {
  readonly kind: ExprKind.Is;
  readonly operand: Expr;
  readonly type: TypeExpr;
}

export interface LiteralExpr {
  readonly kind: ExprKind.Literal;
  readonly value: bigint;
  /** The suffix, such as U8 for 100U8, or "" for a plain number. */
  readonly suffix: string;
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

/** [element, ...]. Every element has the same type, and the array has at least one element. */
export interface ArrayExpr {
  readonly kind: ExprKind.Array;
  readonly elements: readonly Expr[];
}

/** target[index]. The index counts from 0. Chained indexes such as a[i][j] nest. */
export interface IndexExpr {
  readonly kind: ExprKind.Index;
  readonly target: Expr;
  readonly index: Expr;
}

/**
 * One case of a match: the value it matches, then the value of the case. A pattern of
 * undefined is _, which matches any value.
 */
export interface MatchArm {
  readonly pattern: Expr | undefined;
  readonly value: Expr;
}

/** name(args). The arguments are passed in order, and each one must fit its parameter. */
export interface CallExpr {
  readonly kind: ExprKind.Call;
  readonly name: string;
  readonly args: readonly Expr[];
}

/** One field given by a struct literal. */
export interface FieldValue {
  readonly name: string;
  readonly value: Expr;
}

/** NAME { field : value, ... }. Every field of the struct is given once, in any order. */
export interface StructExpr {
  readonly kind: ExprKind.Struct;
  readonly type: StructType;
  readonly fields: readonly FieldValue[];
}

/** target.name reads one field of a struct. */
export interface FieldExpr {
  readonly kind: ExprKind.Field;
  readonly target: Expr;
  readonly name: string;
}

/** match (scrutinee) { case pattern => value; ... }. Only the case that matches runs. */
export interface MatchExpr {
  readonly kind: ExprKind.Match;
  readonly scrutinee: Expr;
  readonly arms: readonly MatchArm[];
}

export type Expr =
  | LiteralExpr
  | IsExpr
  | BooleanExpr
  | IdentifierExpr
  | DerefExpr
  | BinaryExpr
  | NotExpr
  | BlockExpr
  | IfExpr
  | ArrayExpr
  | IndexExpr
  | MatchExpr
  | CallExpr
  | StructExpr
  | FieldExpr;

/** A sequence of statements and the final expression that ends it, if any. */
export interface Body {
  readonly statements: readonly Statement[];
  /** Absent when the sequence ends in a statement. */
  readonly result: Expr | undefined;
}

