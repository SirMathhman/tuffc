// The types of values, and the one relation that says which type fits where.
import { ownedName } from "../../../syntax/types/owned-chain.ts";
import type { Contract } from "../../../syntax/base/ast.ts";
import type { StructType } from "../../../syntax/base/ast.ts";
import { CHAR_SUFFIX, COPY_BOUND, FnMode, SUFFIX_RANGES, Suffix, TEXT_NAME } from "../../../syntax/nodes/ast-kinds.ts";
import { sameStruct } from "../../../syntax/types/same-type.ts";
import { typeName } from "../../../syntax/types/type-name.ts";

/**
 * The type of a value. Booleans are stored as 1 for true and 0 for false. The sized
 * integer types have a fixed range, and only the same type can be combined with them.
 */
export enum ValueKind {
  Number = "number",
  Boolean = "boolean",
  /** One byte of text. */
  Char = "char",
  /** The value of a fn with no value, which is only ever a statement. */
  Void = "void",
  U8 = "u8",
  U16 = "u16",
  U32 = "u32",
  I8 = "i8",
  I16 = "i16",
  I32 = "i32",
  /** The pointer-sized unsigned integer. It is 64 bits wide. */
  USize = "usize",
  /** The pointer-sized signed integer. It is 64 bits wide. */
  ISize = "isize",
  U64 = "u64",
  I64 = "i64",
}

/** A sized integer type: its kind, its suffix, and the smallest and largest value it holds. */
interface SizedType {
  readonly kind: ValueKind;
  readonly suffix: Suffix;
  readonly min: bigint;
  readonly max: bigint;
}

/** The sized integer types, with the ranges that the syntax layer gives each suffix. */
function sized(kind: ValueKind, suffix: Suffix): SizedType {
  const [min, max] = SUFFIX_RANGES[suffix];
  return { kind, suffix, min, max };
}

const SIZED_TYPES: readonly SizedType[] = [
  sized(ValueKind.U8, Suffix.U8),
  sized(ValueKind.U16, Suffix.U16),
  sized(ValueKind.U32, Suffix.U32),
  sized(ValueKind.U64, Suffix.U64),
  sized(ValueKind.I8, Suffix.I8),
  sized(ValueKind.I16, Suffix.I16),
  sized(ValueKind.I32, Suffix.I32),
  sized(ValueKind.I64, Suffix.I64),
  sized(ValueKind.USize, Suffix.USize),
  sized(ValueKind.ISize, Suffix.ISize),
];

/** The smallest and largest value of each sized integer type. */
export const RANGES: ReadonlyMap<ValueKind, readonly [bigint, bigint]> = new Map(
  SIZED_TYPES.map((sized): [ValueKind, readonly [bigint, bigint]] => [sized.kind, [sized.min, sized.max]]),
);

const SUFFIXES: ReadonlyMap<ValueKind, Suffix> = new Map(SIZED_TYPES.map((sized): [ValueKind, Suffix] => [sized.kind, sized.suffix]));

/** The suffix that names a sized integer type, such as U8 or USize. */
export function suffixOf(kind: ValueKind): string {
  return SUFFIXES.get(kind) ?? kind;
}

/** Whether a value is inside the range of a sized type. */
export function inRange(kind: ValueKind, value: bigint): boolean {
  const range = RANGES.get(kind);
  return range === undefined || (value >= range[0] && value <= range[1]);
}

/** Whether a kind is a sized integer type, such as U8. */
export function isSizedKind(kind: ValueKind): boolean {
  return RANGES.has(kind);
}

/** The type of a number literal with this suffix, such as U8 for 100U8. Without a suffix it is a Number. */
export function literalKind(suffix: string): ValueKind {
  if (suffix === CHAR_SUFFIX) return ValueKind.Char;

  return [...RANGES.keys()].find((kind) => suffixOf(kind) === suffix) ?? ValueKind.Number;
}

/**
 * The type of an array: every element has the element type, which may itself be an array type.
 * The length is the number of elements, when it is known before running. It is absent for an
 * element read and for an if whose branches have different lengths.
 */
export interface ArrayKind {
  readonly element: Kind;
  readonly length?: number;
  /** True for a slice [T], whose length is not part of its type. An array fits a slice, and a slice fits no array of a length. */
  readonly slice?: boolean;
  /** The length parameter that names the length, such as L in [T; L]. Two arrays agree on length only when they name the same one. */
  readonly lengthParam?: string;
  /** The owned types the array is, most specific first. */
  readonly owned?: readonly string[];
  /** True for text, whose elements are Char. It fits only other text. */
  readonly text?: boolean;
}

/** The type of a string literal of this many bytes: a shared reference to text of that length. */
export function textKind(length: number): RefKind {
  return { referent: { element: ValueKind.Char, length, text: true }, writable: false };
}

/** The type of `&Str`: a shared reference to text of any length. */
export function textSliceKind(): RefKind {
  return { referent: { element: ValueKind.Char, slice: true, text: true }, writable: false };
}

/** The name the program's arguments are bound to. */
export const ARGS = "args";

/** The type of the program's arguments, `&[&Str]`: a shared reference to a slice of `&Str`. */
export function argsKind(): RefKind {
  return { referent: { element: textSliceKind(), slice: true }, writable: false };
}

/** An array of another element with the shape of an array: a slice if that is one, and text if that is. It has no length. */
export function arrayLike(of: ArrayKind, element: Kind): ArrayKind {
  return { element, slice: of.slice, text: of.text };
}

/** The slice of an array: any length of the same elements, which is text when the array is. */
export function sliceKind(of: ArrayKind): ArrayKind {
  return { element: of.element, slice: true, text: of.text };
}

/** Whether a kind is text, or a reference to text, which == compares by content. */
export function isText(kind: Kind | undefined): boolean {
  if (kind === undefined) return false;
  if (isRefKind(kind)) return isText(kind.referent);

  return isArrayKind(kind) && kind.text === true;
}

/** The type of a struct value, as it was declared. */
export interface StructKind {
  readonly struct: StructType;
}

/** The type of a reference. referent is absent when it is not known before running, and writable is true for &mut. */
export interface RefKind {
  readonly referent: Kind | undefined;
  readonly writable: boolean;
}

/**
 * The type of a value that is one of several types, such as U8 | Bool or Some<I32> | None<I32>. Its
 * members are sized types, Bool, or structs: never a union, a reference, or an array.
 */
export interface UnionKind {
  readonly members: readonly Kind[];
}

/**
 * A type parameter of a generic function, such as T, while its body is checked: the argument is not
 * known yet. It fits only the same parameter, and it may hold a reference, since any type may be the argument.
 */
export interface ParamKind {
  readonly param: string;
  /** The bound of the parameter, such as Int. Undefined when it has none. */
  readonly bound?: string;
  /** The contract, when the bound names one. */
  readonly contract?: Contract;
  /** True for what a contract object refers to. */
  readonly object?: boolean;
}

/** Whether a kind is a slice: an array of any length, which is only ever behind a reference. */
export function isSliceKind(kind: Kind | undefined): boolean {
  return kind !== undefined && isArrayKind(kind) && kind.slice === true;
}

/** Whether a kind is a contract object: a reference to some type that satisfies a contract. */
export function isObjectKind(kind: Kind | undefined): kind is RefKind {
  if (kind === undefined || !isRefKind(kind) || kind.referent === undefined) return false;

  return isParamKind(kind.referent) && kind.referent.object === true;
}

/**
 * What a method call on a name of this kind reaches, and whether it may change it. A reference to a contract object reaches
 * through both, and may change it only when both are &mut. Undefined for a name that holds no reference.
 */
export function reachedKind(kind: Kind): RefKind | undefined {
  if (!isRefKind(kind)) return undefined;
  if (!isObjectKind(kind.referent)) return kind;

  return { referent: kind.referent.referent, writable: kind.writable && kind.referent.writable };
}

/** A type parameter bounded by Int, which every sized integer type satisfies: an arithmetic operator works on it. */
export function isIntParam(kind: Kind | undefined): kind is ParamKind {
  return kind !== undefined && isParamKind(kind) && kind.bound === "Int";
}

/**
 * The type of a function value: the kinds of its parameters, the kind of its result, and its mode. The result is undefined when
 * the body of a closure is not known before running.
 */
export interface FnKind {
  /** Set for a method taken out of a module by a pattern, which runs on the module. */
  readonly ofModule?: boolean;
  readonly params: readonly Kind[];
  readonly result: Kind | undefined;
  readonly mode: FnMode;
}

/** The type of a value: a number or boolean, an array of one type, a struct, a reference, a union of numbers and booleans, a type parameter, or a function. */
export type Kind = ValueKind | ArrayKind | StructKind | RefKind | UnionKind | ParamKind | FnKind;

/** Whether a kind is a function type. */
export function isFnKind(kind: Kind | undefined): kind is FnKind {
  return kind !== undefined && typeof kind === "object" && "mode" in kind;
}

/** How much a function may do with what it sees, from the least to the most: Fn reads, FnMut writes, FnOnce is consumed. */
const MODE_RANK: Readonly<Record<FnMode, number>> = { [FnMode.Fn]: 0, [FnMode.FnMut]: 1, [FnMode.FnOnce]: 2 };

/** Whether a type parameter with this bound is a copy type: one written copy, or one bounded by Int, whose types are all copy types. */
export function isCopyBound(bound: string | undefined): boolean {
  return bound === COPY_BOUND || bound === "Int";
}

export function isParamKind(kind: Kind): kind is ParamKind {
  return !isScalarKind(kind) && "param" in kind;
}

export function isUnionKind(kind: Kind): kind is UnionKind {
  return !isScalarKind(kind) && "members" in kind;
}

export function isRefKind(kind: Kind): kind is RefKind {
  return !isScalarKind(kind) && "writable" in kind;
}

export function isArrayKind(kind: Kind): kind is ArrayKind {
  return !isScalarKind(kind) && "element" in kind;
}

/** The array that a loop goes through: the kind itself, or the array a reference points to. Undefined for anything else. */
export function arrayOf(kind: Kind | undefined): ArrayKind | undefined {
  const array = kind !== undefined && isRefKind(kind) ? kind.referent : kind;
  return array !== undefined && isArrayKind(array) ? array : undefined;
}

export function isStructKind(kind: Kind): kind is StructKind {
  return !isScalarKind(kind) && "struct" in kind;
}

export function isScalarKind(kind: Kind): kind is ValueKind {
  return typeof kind === "string";
}

/** How strictly a value must fit a place. */
interface FitRule {
  /** A plain number fits a sized type. */
  readonly widen: boolean;
  /** Array lengths must agree wherever both are known. */
  readonly lengths: boolean;
  /** A &mut reference is not taken as a & reference. */
  readonly invariant: boolean;
  /** An array may be given where a slice is asked. Only the referent of the outermost &mut, or one behind a shared reference, may. */
  readonly slices: boolean;
  /** A length the checker cannot see fits no fixed length, so an assignment never leaves its length to the run. */
  readonly strict?: boolean;
}

/**
 * The one relation between types: whether a place of the target type can hold a value of the
 * value type. Behind a &mut every inner type must match exactly.
 */
function fits(target: Kind, value: Kind, rule: FitRule): boolean {
  // A type parameter fits only itself, since its argument is not known while the body is checked.
  if (isParamKind(target) || isParamKind(value)) return isParamKind(target) && isParamKind(value) && target.param === value.param && (target.object !== true || target.contract?.id === value.contract?.id);
  if (isRefKind(target)) {
    if (!isRefKind(value)) return false;
    if (rule.invariant ? target.writable !== value.writable : target.writable && !value.writable) return false;
    if (target.referent === undefined || value.referent === undefined) return true;

    // A shared reference to an array only reads it, so its plain numbers fit as they do by value. A &mut does not.
    const arrayOfShared = !target.writable && target.referent !== undefined && isArrayKind(target.referent);
    const direct = target.writable ? rule.slices && isArrayKind(target.referent) : rule.slices;
    const inner = { widen: rule.widen && arrayOfShared && !rule.invariant, lengths: rule.lengths, invariant: rule.invariant || target.writable, slices: direct, strict: rule.strict };
    return fits(target.referent, value.referent, inner);
  }
  if (isArrayKind(target)) {
    if (!isArrayKind(value) || (target.text === true) !== (value.text === true)) return false;
    if (value.slice === true ? target.slice !== true : target.slice === true && !rule.slices) return false;

    const agree = rule.strict === true ? target.slice === true || value.slice === true || (lengthOf(target) !== undefined && lengthOf(target) === lengthOf(value)) : lengthOf(target) === undefined || lengthOf(value) === undefined || lengthOf(target) === lengthOf(value);
    return (!rule.lengths || agree) && fits(target.element, value.element, rule);
  }
  if (isFnKind(target)) {
    // A function that does less fits a place that allows more, so Fn fits FnMut and FnOnce. Only the same mode is the same type.
    if (!isFnKind(value)) return false;

    const modes = rule.invariant ? target.mode === value.mode : MODE_RANK[value.mode] <= MODE_RANK[target.mode];
    if (!modes || target.params.length !== value.params.length) return false;
    if (!target.params.every((param, index) => fits(param, value.params[index] ?? param, { widen: false, lengths: rule.lengths, invariant: true, slices: false, strict: rule.strict }))) return false;

    return target.result === undefined || value.result === undefined || fits(target.result, value.result, rule);
  }
  // A struct seen through a shared path is not the declared one, which would give back the &mut it lost.
  if (isStructKind(target)) return isStructKind(value) && sameStruct(target.struct, value.struct) && (value.struct.shared !== true || target.struct.shared === true);
  if (isUnionKind(target)) {
    // A union value fits when each of its members fits some member of the target.
    // An empty union holds no member, so it fits nothing: a vacuous fit would hide a missing type.
    if (isUnionKind(value)) return value.members.length > 0 && value.members.every((member) => fits(target, member, rule));

    return target.members.some((member) => fits(member, value, rule));
  }

  return target === value || (rule.widen && value === ValueKind.Number && isScalarKind(target) && isSizedKind(target));
}

/** The length of an array kind: its number, or the name of its length parameter. Undefined when the length is not known. */
function lengthOf(kind: ArrayKind): number | string | undefined {
  return kind.lengthParam ?? kind.length;
}

/** Whether two types are the same. Lengths are not compared here; assignment checks them separately. */
export function sameKind(a: Kind, b: Kind): boolean {
  if (isUnionKind(a) || isUnionKind(b)) {
    return isUnionKind(a) && isUnionKind(b) && a.members.length === b.members.length && a.members.every((member) => b.members.some((other) => sameKind(member, other)));
  }

  return fits(a, b, { widen: false, lengths: false, invariant: true, slices: false });
}

/** Whether a place of the target type can take a value of this type. A &mut reference can be taken as a & reference. */
export function acceptsKind(target: Kind, value: Kind): boolean {
  return fits(target, value, { widen: false, lengths: false, invariant: false, slices: true });
}

/**
 * Whether a value of the value type can be stored under the declared type: as acceptsKind, or a
 * plain number for a sized type, with the same length wherever both lengths are known.
 */
export function compatibleKinds(declared: Kind, value: Kind): boolean {
  return fits(declared, value, { widen: true, lengths: true, invariant: false, slices: true });
}

/** Whether a value may be assigned to a place of the declared kind. Unlike compatibleKinds, an array whose length is unknown does not fit. */
export function assignableKinds(declared: Kind, value: Kind): boolean {
  return fits(declared, value, { widen: true, lengths: true, invariant: false, slices: true, strict: true });
}

/**
 * The type of a value that may be either of two types, or undefined when they have none in
 * common. A &mut reference joined with a & reference is a & reference.
 */
export function joinKind(a: Kind, b: Kind): Kind | undefined {
  if (isUnionKind(a) || isUnionKind(b)) {
    if (sameKind(a, b)) return a;

    // A member joined with a union that holds it is the union.
    const [union, other] = isUnionKind(a) ? [a, b] : [b, a];
    return isUnionKind(union) && !isUnionKind(other) && union.members.some((member) => sameKind(member, other)) ? union : undefined;
  }
  if (isRefKind(a) && isRefKind(b)) {
    const writable = a.writable && b.writable;
    if (a.referent === undefined || b.referent === undefined) return { referent: undefined, writable };
    if (writable) {
      if (sameKind(a.referent, b.referent)) return a;

      // A &mut array and a &mut slice join as a &mut slice, the only form both can be given as.
      const sliced = isSliceKind(a.referent) || isSliceKind(b.referent);
      const joined = sliced && a.referent !== undefined && b.referent !== undefined ? joinKind(a.referent, b.referent) : undefined;
      return joined === undefined ? undefined : { referent: joined, writable };
    }

    const referent = joinKind(a.referent, b.referent);
    return referent === undefined ? undefined : { referent, writable };
  }
  if (isArrayKind(a) && isArrayKind(b)) {
    const element = (a.text === true) === (b.text === true) ? joinKind(a.element, b.element) : undefined;
    return element === undefined ? undefined : { element, length: a.length === b.length ? a.length : undefined, slice: a.slice === true || b.slice === true, text: a.text };
  }

  // A plain number takes the sized type of the other result, so 0 joins with an I32 as I32.
  if (a === ValueKind.Number && isScalarKind(b) && isSizedKind(b)) return b;
  if (b === ValueKind.Number && isScalarKind(a) && isSizedKind(a)) return a;

  return sameKind(a, b) ? a : undefined;
}

/** The union of two results that are each a struct or a union of structs, such as Some<I32> and None<I32>, or undefined otherwise. */
export function structUnion(a: Kind, b: Kind): Kind | undefined {
  const members = [a, b].flatMap((kind) => (isUnionKind(kind) ? kind.members : [kind]));
  if (!members.every(isStructKind)) return undefined;

  return { members: members.filter((member, index) => members.findIndex((other) => sameKind(member, other)) === index) };
}

/** The name of a type without its article, such as number or array of number. */
export function kindName(kind: Kind): string {
  // Void is written with a capital, as in source, and takes no article.
  if (kind === ValueKind.Void) return "Void";
  if (isScalarKind(kind)) return kind;
  if (isParamKind(kind)) return kind.param;
  if (isStructKind(kind)) return typeName(kind.struct);
  if (isArrayKind(kind) && kind.owned?.[0] !== undefined) return ownedName(kind.owned[0]);
  // An object is named by its contract, with how it was made, which decides what it can call.
  if (isObjectKind(kind) && kind.referent !== undefined) return `${kind.writable ? "mut " : ""}${kindName(kind.referent)}`;
  // &mut List<I32> reaches a writable object, so mut is written once, and an object made from & is marked.
  if (isRefKind(kind) && kind.writable && isObjectKind(kind.referent) && kind.referent.referent !== undefined) return `&mut ${kind.referent.writable ? "" : "read-only "}${kindName(kind.referent.referent)}`;
  if (isRefKind(kind)) return `${kind.writable ? "&mut " : "&"}${kind.referent === undefined ? "value" : kindName(kind.referent)}`;
  if (isUnionKind(kind)) return kind.members.map(kindName).join(" | ");
  if (isFnKind(kind)) return fnName(kind);

  if (kind.text === true) {
    const length = kind.lengthParam ?? kind.length;
    return kind.slice === true || length === undefined ? TEXT_NAME : `${TEXT_NAME}[${length}]`;
  }

  return `${kind.slice === true ? "slice" : "array"} of ${kindName(kind.element)}`;
}

/** A function type as a message shows it, such as &(I32, I32) => I32. */
function fnName(kind: FnKind): string {
  const prefix = kind.mode === FnMode.FnMut ? "&mut " : kind.mode === FnMode.Fn ? "&" : "";
  const result = kind.result === undefined ? "unknown" : kindName(kind.result);

  return `${prefix}(${kind.params.map(kindName).join(", ")}) => ${result}`;
}

/** The name of a type with its article, such as a number or an array of number. */
export function aKind(kind: Kind): string {
  if (kind === ValueKind.Void) return "Void";
  if (isScalarKind(kind)) return `a ${kind}`;
  if (isObjectKind(kind)) return `a ${kindName(kind)}`;
  if (isParamKind(kind)) return `the type parameter ${kind.param}`;
  if (isStructKind(kind)) return `a struct ${typeName(kind.struct)}`;
  if (isRefKind(kind)) return `a reference ${kindName(kind)}`;
  if (isUnionKind(kind)) return `a union of ${kindName(kind)}`;
  if (isFnKind(kind)) return `a function ${kindName(kind)}`;

  return `${isArrayKind(kind) && (kind.slice === true || kind.text === true) ? "a" : "an"} ${kindName(kind)}`;
}

/** Whether a value of this kind is moved rather than copied: an array or a struct. */
export function isAggregate(kind: Kind | undefined): boolean {
  return kind !== undefined && !isScalarKind(kind) && !isRefKind(kind);
}

/**
 * Whether reading a value of this kind moves it: an array or a struct, except a copy struct, which is copied instead,
 * and a FnOnce function value, which is used up by its first read or call. Fn and FnMut values are copied, and so is
 * a type parameter bounded by copy.
 */
export function movesOnRead(kind: Kind | undefined): boolean {
  if (isFnKind(kind)) return kind.mode === FnMode.FnOnce;
  if (kind !== undefined && isParamKind(kind) && isCopyBound(kind.bound)) return false;

  if (kind !== undefined && isArrayKind(kind) && isCopyArray(kind)) return false;

  return isAggregate(kind) && !(kind !== undefined && isStructKind(kind) && kind.struct.copy === true);
}

/**
 * An array of copy elements is copy, as in Rust, unless it is owned or a slice: the elements are copied with it.
 * A &mut element is never copied, since two copies would then reach one place through two live names.
 */
function isCopyArray(kind: ArrayKind): boolean {
  if (kind.slice === true || (kind.owned !== undefined && kind.owned.length > 0)) return false;
  if (isRefKind(kind.element) && kind.element.writable === true) return false;

  return !movesOnRead(kind.element) && !isFnKind(kind.element);
}

/** The owned types that a struct or array kind is, or undefined for any other kind. */
export function ownedChainOf(kind: Kind): readonly string[] | undefined {
  if (isScalarKind(kind)) return undefined;
  if (isStructKind(kind)) return kind.struct.owned;

  return isArrayKind(kind) ? kind.owned : undefined;
}

/** The struct or array kind with the owned types chain in place of its own. */
export function withOwnedChain<Aggregate extends ArrayKind | StructKind>(kind: Aggregate, chain: readonly string[] | undefined): ArrayKind | StructKind {
  return isStructKind(kind) ? { struct: { ...kind.struct, owned: chain } } : { ...kind, owned: chain };
}

/** The 64-bit kinds, whose values are bigint in JavaScript. */
export const BIG: ReadonlySet<ValueKind> = new Set([ValueKind.U64, ValueKind.I64, ValueKind.USize, ValueKind.ISize]);
