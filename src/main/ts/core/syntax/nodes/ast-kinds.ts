// The kinds that tag every node, and the path separator. This file imports nothing, so every module may read it.

/** The separator of a path into a namespace, such as Foo::get. */
export const PATH_SEPARATOR = "::";

/** The suffix of a receiver's name, such as Point.this or [I32; 3].this. A plain name cannot contain a dot, so no variable has it. */
export const RECEIVER_SUFFIX = ".this";

/** Whether a name is a receiver's, which holds the value of the first parameter of a method. */
export function isReceiverName(name: string): boolean {
  return name.endsWith(RECEIVER_SUFFIX);
}

/** The path of a member of a namespace: the namespace's name, the separator, then the member's name. */
export function memberPath(namespace: string, member: string): string {
  return `${namespace}${PATH_SEPARATOR}${member}`;
}

/**
 * The suffix that makes a number literal a sized integer, such as 100U8, and names that type. The tokenizer,
 * the reserved names, and the sized types of kinds.ts all read this one list.
 */
export enum Suffix {
  U8 = "U8",
  U16 = "U16",
  U32 = "U32",
  U64 = "U64",
  I8 = "I8",
  I16 = "I16",
  I32 = "I32",
  I64 = "I64",
  USize = "USize",
  ISize = "ISize",
}

/**
 * The smallest and largest value of each sized integer type, by its suffix. USize and ISize are 64 bits wide, the same as U64 and I64.
 * The one table of these ranges: the checker, the run, and the parser of TYPE::MAX and TYPE::MIN all read it.
 */
export const SUFFIX_RANGES: Readonly<Record<Suffix, readonly [bigint, bigint]>> = {
  [Suffix.U8]: [0n, 255n],
  [Suffix.U16]: [0n, 65535n],
  [Suffix.U32]: [0n, 4294967295n],
  [Suffix.U64]: [0n, 18446744073709551615n],
  [Suffix.I8]: [-128n, 127n],
  [Suffix.I16]: [-32768n, 32767n],
  [Suffix.I32]: [-2147483648n, 2147483647n],
  [Suffix.I64]: [-9223372036854775808n, 9223372036854775807n],
  [Suffix.USize]: [0n, 18446744073709551615n],
  [Suffix.ISize]: [-9223372036854775808n, 9223372036854775807n],
};

/** A sized type's bound, such as I32::MAX: the value and the suffix that gives its type. */
export interface SizedBound {
  readonly suffix: Suffix;
  readonly value: bigint;
}

/**
 * The value that a name such as I32::MAX or I32::MIN stands for: a sized type's largest or smallest value, with that type's suffix.
 * Any other name gives undefined.
 */
export function sizedBound(name: string): SizedBound | undefined {
  const at = name.indexOf(PATH_SEPARATOR);
  if (at < 0) return undefined;

  const suffix = Object.values(Suffix).find((candidate) => candidate === name.slice(0, at));
  const member = name.slice(at + PATH_SEPARATOR.length);
  if (suffix === undefined || (member !== "MAX" && member !== "MIN")) return undefined;

  const [min, max] = SUFFIX_RANGES[suffix];
  return { suffix, value: member === "MAX" ? max : min };
}

/** The suffix that makes a number literal a Char, which a quoted character such as 'a' is read as. No source can write it after a number. */
export const CHAR_SUFFIX = "Char";

/** The type name of text: Str[L] owns L bytes, and &Str is a view of text of any length. */
export const TEXT_NAME = "Str";

/** The kind of each statement. Each member's value is the kind's name. */
export enum StatementKind {
  Let = "let",
  LetPattern = "let-pattern",
  Assign = "assign",
  Expression = "expression",
  Block = "block",
  AssignDeref = "assign-deref",
  If = "if",
  While = "while",
  For = "for",
  AssignElement = "assign-element",
  Fn = "fn",
  OutFn = "out-fn",
  Namespace = "namespace",
  Yield = "yield",
  Return = "return",
  Break = "break",
  Continue = "continue",
  Satisfies = "satisfies",
}

/** The kind of each expression. Each member's value is the kind's name. */
export enum ExprKind {
  Deref = "deref",
  Host = "host",
  Ref = "ref",
  Literal = "literal",
  /** A quoted string such as "hi": a reference to its bytes. */
  Text = "text",
  Boolean = "boolean",
  Void = "void",
  Identifier = "identifier",
  Binary = "binary",
  Not = "not",
  Is = "is",
  IsPattern = "is-pattern",
  Block = "block",
  If = "if",
  Array = "array",
  Index = "index",
  Match = "match",
  Call = "call",
  Struct = "struct",
  Field = "field",
  ThisScope = "this-scope",
  ContractObject = "contract-object",
  /** (x : T, ...) => body: a closure, whose result is the type of its body. */
  Lambda = "lambda",
}

/** The type named after "is": a sized integer such as U8, Bool, or an array of a type with a length. */
export enum TypeKind {
  Sized = "sized",
  Bool = "bool",
  Char = "char",
  Void = "void",
  Array = "array",
  Struct = "struct",
  Ref = "ref",
  Union = "union",
  Param = "param",
  /** The return type of a method, which is the type of its body. Known only once the body is checked. */
  Inferred = "inferred",
  /** A length given as a type argument, such as 3 in computeSum<I32, 3>(). It is only ever the argument for a length parameter. */
  Length = "length",
  /** A function type: (A, B) => R, with the mode its spelling gives. */
  Fn = "fn",
}

/** How a function value may be called: Fn reads its captures, FnMut writes them, and FnOnce is consumed by its call. */
export enum FnMode {
  Fn = "fn",
  FnMut = "fn-mut",
  FnOnce = "fn-once",
}

/** The bounds a type parameter may have, such as T : Int or L : USize. Int is any sized integer type, and USize is a length. */
export const TYPE_BOUNDS: readonly string[] = ["Int", "USize"];

/** The bound of a type parameter written as copy T: its values are copied, not moved, so only a copyable type gives it. */
export const COPY_BOUND = "copy";

/** The kind of a pattern: [a, b] takes the parts of an array, and { x, y } takes the fields of a struct. */
export enum PatternKind {
  Array = "array",
  Struct = "struct",
}

/** One part of a pattern: the name it binds, or undefined for _, and for a struct pattern the field it takes. */
export interface PatternPart {
  readonly name: string | undefined;
  readonly mutable: boolean;
  readonly field?: string;
}

/** The start of the name that a "_" value is read as. No source can write it, so it never meets a written name. */
const PLACEHOLDER = "_@";

/** The name of the "_" whose token is at position. */
export function placeholderName(position: number): string {
  return `${PLACEHOLDER}${position}`;
}

export function isPlaceholder(name: string): boolean {
  return name.startsWith(PLACEHOLDER);
}

/** The token position of a placeholder's "_", which orders the placeholders of a closure as written. */
export function placeholderPosition(name: string): number {
  return Number(name.slice(PLACEHOLDER.length));
}

/** A name as a message writes it: a placeholder is written "_". */
export function writtenAs(name: string): string {
  return isPlaceholder(name) ? "_" : name;
}
