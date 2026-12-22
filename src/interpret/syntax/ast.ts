import type { Operator } from "./tokenize.ts";
import { StatementKind, ExprKind, TypeKind, type FnMode, type PatternKind, type PatternPart } from "./ast-kinds.ts";
import type { LiteralExpr, ThisScopeExpr, BooleanExpr, VoidExpr, IdentifierExpr } from "./nodes/expr-ast.ts";
import type { ContractMethodOf, ContractOf, ContractParamOf, SatisfiesStatementOf, TypeBoundOf } from "./nodes/contract-ast.ts";
import type { SizedType, BoolType, VoidType, LengthType, InferredType } from "./nodes/type-ast.ts";
export { StatementKind, ExprKind, TypeKind, PatternKind, type PatternPart } from "./ast-kinds.ts";

export interface LetStatement {
  readonly kind: StatementKind.Let;
  readonly name: string;
  readonly mutable: boolean;
  readonly value: Expr;
  /** The type after ":", when the let names one. */
  readonly annotation?: TypeExpr;
  /** True for out let: the name is a field of the struct that the fn whose body holds it returns. */
  readonly out?: boolean;
  /** True for a let that a method uses and that is not out: a private field of that struct. */
  readonly captured?: boolean;
}

/**
 * A pattern in a let, is test, or match case. It takes the parts of an array or the fields of a struct,
 * one level deep. Borrowed, written with a prefix &, it binds an immutable reference to each part of the
 * named value instead of taking the parts, so the value is not moved.
 */
export interface Pattern {
  readonly kind: PatternKind;
  readonly parts: readonly PatternPart[];
  readonly borrowed?: boolean;
  /** The struct the pattern names, such as Some<I32> in Some<I32> { field }. The value must be that struct. */
  readonly named?: StructType;
}

/**
 * let PATTERN = value; with a pattern, which binds each name of the pattern to a part of the value.
 * lenient is set on the let that an if with a pattern test adds, whose value the test has already
 * matched: a length or field mismatch there is not an error, because the branch never runs.
 */
export interface LetPatternStatement {
  readonly kind: StatementKind.LetPattern;
  readonly pattern: Pattern;
  readonly value: Expr;
  readonly lenient?: boolean;
  /** Set on the let that a pattern test adds to its then-branch. It reads the value and does not move it. */
  readonly test?: boolean;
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

/** *TARGET = expression ; writes through the reference TARGET. levels counts the * marks. */
export interface AssignDerefStatement {
  readonly kind: StatementKind.AssignDeref;
  readonly target: Expr;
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

/**
 * for (name in iterable) { statements }. The iterable is an array, which is borrowed for the whole loop. The name is a
 * read-only copy of each element, bound in a scope of its own for each run, and a for has no value.
 */
export interface ForStatement {
  readonly kind: StatementKind.For;
  readonly name: string;
  readonly iterable: Expr;
  readonly body: readonly Statement[];
}

/** One parameter of a fn: its name and the type its argument must have. */
export interface FnParam {
  readonly name: string;
  readonly type: TypeExpr;
  /** True for out name: the parameter is a public field of the struct its fn returns. */
  readonly out?: boolean;
}

/**
 * fn NAME(params) : returnType => body ; declares a function. The statements after it can
 * call it, but its own body cannot, since the name is added after the body is captured.
 */
export interface FnStatement {
  readonly kind: StatementKind.Fn;
  readonly name: string;
  /** The type parameters, such as T in fn id<T>(x: T) : T. Empty for an ordinary function. */
  readonly typeParams: readonly string[];
  /** The bounds of the type parameters that have one, such as T : Int. */
  readonly typeBounds?: readonly TypeBound[];
  readonly params: readonly FnParam[];
  readonly returnType: ReturnTypeExpr;
  readonly body: Expr;
  /** True for a fn without a return type, whose body ends in this: returnType is then the struct the name stands for. */
  readonly thisResult?: boolean;
}

/**
 * out fn NAME(out PARAM : TYPE, ...) => body ; inside a fn body. Its return type is the type of the body, and its
 * params are written with out. It is a method of the struct the fn returns, called as NAME.NAME(...).
 */
export interface OutFnStatement {
  /** True for a fn of a struct-fn that its methods call: a method that only they see. */
  readonly private?: boolean;
  /** True when the body ends in this, so returnType is the placeholder of the struct the method builds. */
  readonly thisResult?: boolean;
  readonly kind: StatementKind.OutFn;
  readonly name: string;
  /** The receiver, &NAME.this, &mut NAME.this, or NAME.this, when the out fn takes one. Its params are the rest. */
  readonly receiver?: FnParam;
  readonly params: readonly FnParam[];
  readonly body: Expr;
  /** Declared with a return type, Void or &mut NAME.this: the body changes the out lets of its struct, through the caller's mut name. */
  readonly mutates?: boolean;
  /** The declared return type: Void, or a reference to the receiver's struct. Absent when the type is the body's. */
  readonly returnType?: TypeExpr;
}

export type Contract = ContractOf<TypeExpr>;
export type ContractMethod = ContractMethodOf<TypeExpr>;
export type ContractParam = ContractParamOf<TypeExpr>;
export type TypeBound = TypeBoundOf<TypeExpr>;
export type SatisfiesStatement = SatisfiesStatementOf<TypeExpr, StructType>;

export type Statement =
  | SatisfiesStatement
  | LetStatement
  | LetPatternStatement
  | AssignStatement
  | ExpressionStatement
  | BlockStatement
  | AssignDerefStatement
  | IfStatement
  | WhileStatement
  | ForStatement
  | AssignElementStatement
  | FnStatement
  | OutFnStatement
  | NamespaceStatement
  | YieldStatement
  | ReturnStatement;

/**
 * namespace NAME { declarations }. The statements are its fns and nested namespaces, and functions names the ones that
 * NAME::function reaches from outside.
 */
/** "yield EXPR;": leaves the braced block that holds it with the value of EXPR. */
export interface YieldStatement {
  readonly kind: StatementKind.Yield;
  readonly value: Expr;
}

/** "return EXPR;": leaves the fn that holds it with the value of EXPR, from inside any blocks and operands. */
export interface ReturnStatement {
  readonly kind: StatementKind.Return;
  readonly value: Expr;
}

export interface NamespaceStatement {
  readonly kind: StatementKind.Namespace;
  readonly name: string;
  readonly statements: readonly Statement[];
  readonly functions: readonly string[];
  /** The modules that NAME::module reaches from outside, each holding its value under that path. */
  readonly modules: readonly string[];
}

/** *operand reads the value that the reference operand points to. **operand follows two references. levels counts the * marks. */
export interface DerefExpr {
  readonly kind: ExprKind.Deref;
  readonly operand: Expr;
  readonly levels: number;
}

/**
 * &[mut] NAME[index]... : a reference to NAME, or to one element of it when indexes are
 * given. writable is true for &mut.
 */
export interface RefExpr {
  readonly kind: ExprKind.Ref;
  readonly name: string;
  readonly indexes: readonly Expr[];
  readonly writable: boolean;
}

export interface ArrayType {
  readonly kind: TypeKind.Array;
  readonly element: TypeExpr;
  /** The length, when it is a number. It is 0n when lengthParam names the length instead. */
  readonly length: bigint;
  /** The length parameter, such as L in [T; L], which a type argument gives. Undefined when the length is a number. */
  readonly lengthParam?: string;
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
  /** True for a private field, which only the methods of its struct read. */
  readonly hidden?: boolean;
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
  /** The bound of the parameter, such as Int in T : Int. Undefined when it has none. */
  readonly bound?: string;
  /** The contract, when the bound names one. */
  readonly contract?: Contract;
}

/**
 * A struct declared with "struct". id is where its name is declared, so two declarations never share one.
 * A generic struct lists its params. A use such as Box<U8> is an instance: args holds its type
 * arguments, and template is the generic struct it was made from.
 */
export interface StructType {
  readonly kind: TypeKind.Struct;
  readonly name: string;
  /** The name a message shows, when it is not the name: a struct of a namespace shows its path, such as Foo::P. */
  readonly display?: string;
  readonly id: number;
  readonly params: readonly string[];
  readonly args: readonly TypeExpr[];
  readonly template?: StructType;
  /** True for the template of a generic struct-fn, which is built by calling the fn, never by a literal. */
  readonly fromFn?: boolean;
  /** Set for the struct of a struct-fn: the contracts declared for it, which its instances share. */
  readonly satisfied?: Contract[];
  readonly fields: readonly FieldDecl[];
  /** The placeholder of a fn without a return type holds the struct its body gives. The checker sets it, once per parse. */
  resolution?: StructType;
  /** The methods of a struct given by a fn's body: its out fns, each called as NAME.method(...). */
  readonly methods?: readonly MethodDecl[];
  /** True for a struct declared copy: reading it copies it, so it does not move. Its fields are numbers, booleans, or copy structs. */
  readonly copy?: boolean;
}

/** An out fn of a struct. Its body reads the struct's fields and its own params, and nothing else. */
export interface MethodDecl {
  readonly name: string;
  readonly private?: boolean;
  readonly thisResult?: boolean;
  readonly receiver?: FnParam;
  readonly params: readonly FnParam[];
  readonly returnType: TypeExpr;
  readonly body: Expr;
  /** Whether the method changes the fields of the struct it is called on. */
  readonly mutates?: boolean;
}

/** &(A, B) => R, &mut (A, B) => R, or (A, B) => R, for the modes Fn, FnMut and FnOnce. */
export interface FnType {
  readonly kind: TypeKind.Fn;
  readonly mode: FnMode;
  readonly params: readonly TypeExpr[];
  readonly result: TypeExpr;
}

export type TypeExpr = SizedType | BoolType | VoidType | ArrayType | StructType | RefType | UnionType | ParamType | LengthType | FnType;

export type ReturnTypeExpr = TypeExpr | InferredType;

/** operand is type: true when the operand has the type. Its type is boolean. */
export interface IsExpr {
  readonly kind: ExprKind.Is;
  readonly operand: Expr;
  readonly type: TypeExpr;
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

/** name is PATTERN: a test that the name has the pattern's shape. In the then-branch of an if it binds the pattern's names. */
export interface IsPatternExpr {
  readonly kind: ExprKind.IsPattern;
  readonly operand: Expr;
  readonly pattern: Pattern;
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

/** The length of [value; length]: a number, or the length parameter that a call gives. */
export interface RepeatCount {
  readonly count: bigint;
  readonly param?: string;
}

/** [element, ...]. Every element has the same type, and the array has at least one element. */
export interface ArrayExpr {
  readonly kind: ExprKind.Array;
  readonly elements: readonly Expr[];
  /** Set for [value; length], whose one element is copied length times. */
  readonly repeat?: RepeatCount;
}

/** target[index]. The index counts from 0. Chained indexes such as a[i][j] nest. */
export interface IndexExpr {
  readonly kind: ExprKind.Index;
  readonly target: Expr;
  readonly index: Expr;
}

/**
 * One case of a match: the value it matches, then the value of the case. A pattern of
 * undefined with no shape is _, which matches any value. A shape is an array or struct
 * pattern, such as [a, b], which matches every value of that shape and binds its names
 * in the value of the case.
 */
export interface MatchArm {
  readonly pattern: Expr | undefined;
  readonly shape?: Pattern;
  readonly value: Expr;
}

/**
 * name(args), or name<T, ...>(args) for a generic function. The arguments are passed in order, and
 * each one must fit its parameter. The type arguments give the type parameters in order.
 */
export interface CallExpr {
  readonly kind: ExprKind.Call;
  readonly name: string;
  readonly typeArgs: readonly TypeExpr[];
  readonly args: readonly Expr[];
  /** True for this.f(): the function must be one of the names a bare this holds, as this.name requires. */
  readonly local?: boolean;
  /** The name before the dot in NAME.f(...): f is then a method of the struct that NAME holds. */
  readonly receiver?: string;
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
  | VoidExpr
  | IsExpr
  | IsPatternExpr
  | BooleanExpr
  | IdentifierExpr
  | DerefExpr
  | RefExpr
  | BinaryExpr
  | NotExpr
  | BlockExpr
  | IfExpr
  | ArrayExpr
  | IndexExpr
  | MatchExpr
  | CallExpr
  | StructExpr
  | FieldExpr
  | ThisScopeExpr
  | LambdaExpr;

/** (x : T, ...) => body. The closure reads and writes the names it sees, by reference. */
export interface LambdaExpr {
  readonly kind: ExprKind.Lambda;
  readonly params: readonly LambdaParam[];
  /** The result type written after the parameters, such as I32 in (x : I32) : I32 => x. */
  readonly result?: TypeExpr;
  readonly body: Expr;
}

/** A closure parameter. Its type is absent when not written: the checker takes it from the parameter the closure is passed to. */
export interface LambdaParam {
  readonly name: string;
  readonly type?: TypeExpr;
}

/** A sequence of statements and the final expression that ends it, if any. */
export interface Body {
  readonly statements: readonly Statement[];
  /** Absent when the sequence ends in a statement. */
  readonly result: Expr | undefined;
}


export type { SizedType, BoolType, VoidType, LengthType, InferredType } from "./nodes/type-ast.ts";
export type { LiteralExpr, ThisScopeExpr, BooleanExpr, VoidExpr, IdentifierExpr } from "./nodes/expr-ast.ts";
