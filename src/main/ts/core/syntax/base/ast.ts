import type { Operator } from "./tokenize.ts";
import { StatementKind, ExprKind, TypeKind, type FnMode, type PatternKind, type PatternPart } from "../nodes/ast-kinds.ts";
import type { LiteralExpr, ThisScopeExpr, BooleanExpr, TextExpr, VoidExpr, IdentifierExpr } from "../nodes/expr-ast.ts";
import type { ContractMethodOf, ContractOf, ContractParamOf, SatisfiesStatementOf, TypeBoundOf } from "../nodes/contract-ast.ts";
import type { SizedType, BoolType, CharType, VoidType, LengthType, InferredType } from "../nodes/type-ast.ts";
import type { FnParamOf, FnStatementOf, MethodDeclOf, OutFnStatementOf } from "../nodes/fn-ast.ts";
export { StatementKind, ExprKind, TypeKind, PatternKind, type PatternPart } from "../nodes/ast-kinds.ts";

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
  /** Set for a pattern whose value is a module, which the pattern reads by its fields and methods, and never moves. */
  readonly module?: boolean;
  /** Set for &mut { ... } on a module: each name is a writable reference to its field, or a method that changes the module. */
  readonly writable?: boolean;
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

export type FnParam = FnParamOf<TypeExpr>;
export type FnStatement = FnStatementOf<TypeExpr, Expr>;
export type OutFnStatement = OutFnStatementOf<TypeExpr, Expr>;
export type MethodDecl = MethodDeclOf<TypeExpr, Expr>;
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
  /** The range of &NAME[index]...[start..end], which makes a reference to a slice of what the indexes reach. */
  readonly range?: SliceRange;
}

/** The ends of a range, such as 1..3. start is included and end is not. A missing end is the first or last element. */
export interface SliceRange {
  readonly start?: Expr;
  readonly end?: Expr;
}

export interface ArrayType {
  readonly kind: TypeKind.Array;
  readonly element: TypeExpr;
  /** The length, when it is a number. It is 0n when lengthParam names the length instead. */
  readonly length: bigint;
  /** True for [T], a slice: an array of any length, which is only ever behind a reference. */
  readonly slice?: boolean;
  /** The length parameter, such as L in [T; L], which a type argument gives. Undefined when the length is a number. */
  readonly lengthParam?: string;
  /** The owned types this type is, most specific first, as owned type declares them. */
  readonly owned?: readonly string[];
  /** True for Str[L] and Str: text, which behaves as an array of Char and is not one. */
  readonly text?: boolean;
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
  /** The one value that a Bool field takes, as an imported field of the type true or false does. */
  readonly must?: boolean;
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
  /** True for what a contract object refers to, which has no size, so it is only reached through the object. */
  readonly object?: boolean;
}

/** List<I32>(value): a contract object made from value, which is a reference to a type that satisfies the contract. */
export interface ContractObjectExpr {
  readonly kind: ExprKind.ContractObject;
  readonly contract: Contract;
  readonly value: Expr;
}

/**
 * A struct declared with "struct". id is where its name is declared, so two declarations never share one.
 * A generic struct lists its params. A use such as Box<U8> is an instance: args holds its type
 * arguments, and template is the generic struct it was made from.
 */
export interface StructType {
  readonly kind: TypeKind.Struct;
  /** True for an extern type, which has no fields and which only a host builds. */
  readonly opaque?: boolean;
  /** True for the struct of a module, whose one value later modules may call into. */
  readonly module?: boolean;
  readonly name: string;
  /** The name a message shows, when it is not the name: a struct of a namespace shows its path, such as Foo::P. */
  readonly display?: string;
  readonly id: number;
  readonly params: readonly string[];
  readonly args: readonly TypeExpr[];
  readonly template?: StructType;
  /** True for the template of a generic struct-fn, which is built by calling the fn, never by a literal. */
  readonly fromFn?: boolean;
  /** Set for the template of a struct-fn: its type parameters as declared, with their bounds. */
  readonly declared?: readonly TypeExpr[];
  /** Set for the struct of a struct-fn: the contracts declared for it, which its instances share. */
  readonly satisfied?: Contract[];
  readonly fields: readonly FieldDecl[];
  /** The placeholder of a fn without a return type holds the struct its body gives. The checker sets it, once per parse. */
  resolution?: StructType;
  /** The methods of a struct given by a fn's body: its out fns, each called as NAME.method(...). */
  readonly methods?: readonly MethodDecl[];
  /** True for a struct seen through a shared path, whose fields have lost every &mut. */
  readonly shared?: boolean;
  /** True for a struct declared copy: reading it copies it, so it does not move. Its fields are numbers, booleans, or copy structs. */
  readonly copy?: boolean;
  /** The owned types this struct is, most specific first, as owned type declares them. The name stays the struct's own. */
  readonly owned?: readonly string[];
}

/** &(A, B) => R, &mut (A, B) => R, or (A, B) => R, for the modes Fn, FnMut and FnOnce. */
export interface FnType {
  readonly kind: TypeKind.Fn;
  readonly mode: FnMode;
  readonly params: readonly TypeExpr[];
  readonly result: TypeExpr;
}

export type TypeExpr = SizedType | BoolType | CharType | VoidType | ArrayType | StructType | RefType | UnionType | ParamType | LengthType | FnType;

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
  /** Set for the call inside a method value of a receiver taken by value, which takes the name as a call by name does. */
  readonly takesReceiver?: boolean;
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

/** The body of an extern fn: a call of the host function NAME with the fn's parameters, which it returns as returnType. */
export interface HostExpr {
  readonly kind: ExprKind.Host;
  readonly name: string;
  readonly params: readonly string[];
  /** The declared type of each parameter, which says how a function that it passes is converted. */
  readonly paramTypes: readonly TypeExpr[];
  /** The parameters that are &Str. A host is given each as a JS string, one of the two conversions at the boundary, with &global Str results the other. */
  readonly texts: readonly string[];
  /** The parameters that are &[&Str], a slice of text. A host is given each as a JS array of strings, decoded as the texts are. */
  readonly lists: readonly string[];
  /** Whether the result is &global Str: a JS string the host returns, which is converted and kept for the whole run. */
  readonly global: boolean;
  readonly returnType: TypeExpr;
}

export type Expr =
  | HostExpr
  | LiteralExpr
  | VoidExpr
  | IsExpr
  | IsPatternExpr
  | BooleanExpr
  | TextExpr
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
  | ContractObjectExpr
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


export { Relation, type Refinement, type SizedType, type BoolType, type CharType, type VoidType, type LengthType, type InferredType } from "../nodes/type-ast.ts";
export type { LiteralExpr, ThisScopeExpr, BooleanExpr, TextExpr, VoidExpr, IdentifierExpr } from "../nodes/expr-ast.ts";
