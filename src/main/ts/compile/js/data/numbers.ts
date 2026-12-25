// How the standalone compiler holds numbers: up to 32 bits as a number, 64 bits as a bigint, a boolean as a boolean, and the
// checks that keep each inside its type.
import { wrap } from "./unions.ts";
import { sameChain, storedChain } from "../../../core/syntax/types/owned-chain.ts";
import { isFnKind, isSizedKind, ValueKind, type Kind, isArrayKind, isRefKind, isUnionKind, ownedChainOf } from "../../../core/semantics/types/base/kinds.ts";
import { ARITHMETIC, arithmeticKind } from "../../../core/semantics/types/base/operate.ts";
import { Operator } from "../../../core/syntax/base/tokenize.ts";
import { BIG, isViewKind, sameForm } from "../base/kinds.ts";
import { DROP_KEY, hold, type Emitted, type Writer } from "../base/writer.ts";


const COMPARISONS: ReadonlyMap<Operator, string> = new Map([
  [Operator.Equal, "==="],
  [Operator.NotEqual, "!=="],
  [Operator.Less, "<"],
  [Operator.Greater, ">"],
  [Operator.LessEqual, "<="],
  [Operator.GreaterEqual, ">="],
]);

/**
 * The value as the type wanted. Only a plain number changes type, to a sized one that it must fit. Undefined for any other
 * change of type, which this backend does not write.
 */
export function convert(writer: Writer, value: Emitted, wanted: Kind, consumed = false): Emitted | undefined {
  // A value keeps the owned types it has, which choose its drop. A place whose type would forget them is not written.
  const owned = ownedChainOf(value.kind);
  if (!consumed && owned !== undefined && !sameChain(storedChain(ownedChainOf(wanted), owned), ownedChainOf(wanted))) {
    // A value that forgets its owned type carries the drop of that type with it.
    const drop = owned[0] === undefined ? undefined : writer.ownedDrops.get(owned[0]);
    if (drop === undefined || typeof value.kind === "string" || isUnionKind(wanted)) return undefined;

    writer.lines.push(`${value.js}[${DROP_KEY}] = ${drop};`);
    return { js: value.js, kind: wanted };
  }
  if (sameForm(value.kind, wanted)) return { js: value.js, kind: wanted };
  if (typeof wanted !== "string" && isUnionKind(wanted)) return wrap(writer, value, wanted);

  // A reference to an array taken as a reference to a slice is a view of all of it.
  const from = referent(value.kind);
  const to = referent(wanted);
  if (isViewKind(to) && from !== undefined && typeof from !== "string" && isArrayKind(from) && from.slice !== true && sameForm(from.element, to.element)) return hold(writer, `$.view(${value.js}.o[${value.js}.k])`, wanted);
  if (readsAsSized(value.kind, wanted)) return { js: value.js, kind: wanted };

  const element = sizedElement(value.kind, wanted);
  if (element !== undefined) return hold(writer, `$.fitAll(${value.js}, "${element}")`, wanted);

  const fitted = fittedFn(writer, value, wanted);
  if (fitted !== undefined) return fitted;
  // A union that the check has narrowed to one member is that member's value.
  if (typeof value.kind !== "string" && isUnionKind(value.kind)) return value.kind.members.some((member) => sameForm(member, wanted)) ? { js: `${value.js}.v`, kind: wanted } : undefined;
  if (value.kind !== ValueKind.Number || typeof wanted !== "string" || !isSizedKind(wanted)) return undefined;

  return hold(writer, fitText(value.js, wanted), wanted);
}

/** The JavaScript that fits a plain number to a sized type, which the number must lie within. */
function fitText(js: string, wanted: ValueKind): string {
  return BIG.has(wanted) ? `$.fitBig(BigInt(${js}), "${wanted}")` : `$.fit(${js}, "${wanted}")`;
}

/**
 * A function that gives a plain number, where one that gives a sized type is wanted: each call fits its result to that type, as a
 * let of the type would. The parameters have the same kinds, so the arguments pass through unchanged.
 */
function fittedFn(writer: Writer, value: Emitted, wanted: Kind): Emitted | undefined {
  if (!isFnKind(value.kind) || !isFnKind(wanted)) return undefined;
  if (value.kind.result !== ValueKind.Number || typeof wanted.result !== "string" || !isSizedKind(wanted.result)) return undefined;
  if (value.kind.params.length !== wanted.params.length || !value.kind.params.every((param, index) => sameForm(param, wanted.params[index] ?? param))) return undefined;

  return hold(writer, `(...args) => ${fitText(`${value.js}(...args)`, wanted.result)}`, wanted);
}

/**
 * Whether a value is a shared reference to plain numbers, read through a type that sizes them. The elements stay where they are,
 * and a plain number and one of up to 32 bits are held alike.
 */
function readsAsSized(value: Kind, wanted: Kind): boolean {
  const from = referent(value);
  const to = referent(wanted);
  if (typeof wanted === "string" || !isRefKind(wanted) || wanted.writable || from === undefined || to === undefined) return false;
  if (typeof from === "string" || typeof to === "string" || !isArrayKind(from) || !isArrayKind(to) || from.slice !== to.slice) return false;

  return from.element === ValueKind.Number && typeof to.element === "string" && isSizedKind(to.element) && !BIG.has(to.element);
}

/** The type that each plain number of an array, or of its nested arrays, takes where sized ones are wanted. */
function sizedElement(value: Kind, wanted: Kind): ValueKind | undefined {
  if (typeof value === "string" || typeof wanted === "string" || !isArrayKind(value) || !isArrayKind(wanted) || value.slice === true || wanted.slice === true) return undefined;
  if (value.element !== ValueKind.Number) return sizedElement(value.element, wanted.element);

  return typeof wanted.element === "string" && isSizedKind(wanted.element) ? wanted.element : undefined;
}

/** What a reference kind points to. */
function referent(kind: Kind): Kind | undefined {
  return typeof kind !== "string" && isRefKind(kind) ? kind.referent : undefined;
}

/** The JavaScript of a literal of the type, or undefined for one this backend does not write. */
export function literal(value: bigint, kind: ValueKind): string | undefined {
  if (BIG.has(kind)) return `${value}n`;
  if (kind === ValueKind.Boolean || kind === ValueKind.Void) return undefined;

  return value <= BigInt(Number.MAX_SAFE_INTEGER) ? `${value}` : undefined;
}

function arithmetic(op: Operator, a: string, b: string, kind: ValueKind, safe: boolean): string | undefined {
  const big = BIG.has(kind);
  if (kind === ValueKind.Boolean || kind === ValueKind.Char || kind === ValueKind.Void) return undefined;

  const raw = op === Operator.Plus ? `${a} + ${b}` : op === Operator.Minus ? `${a} - ${b}` : op === Operator.Times ? `${a} * ${b}` : `$.${big ? "divBig" : "div"}(${a}, ${b})`;
  // Adding 0 turns -0 into 0, which the check of the range does too.
  if (kind === ValueKind.Number) return safe ? `(${raw} + 0)` : `$.safe(${raw})`;

  return `$.${big ? "fitBig" : "fit"}(${raw}, "${kind}")`;
}

/** An arithmetic or comparison of two values already emitted. && and || are written by the caller, which skips a side. */
export function binary(writer: Writer, op: Operator, left: Emitted, right: Emitted, safe = false): Emitted | undefined {
  if (typeof left.kind !== "string" || typeof right.kind !== "string") return undefined;

  const adopted = arithmeticKind(op, left.kind, right.kind);
  const a = adopted === undefined ? left : convert(writer, left, adopted);
  const b = adopted === undefined ? right : convert(writer, right, adopted);
  const kind = a?.kind;
  if (a === undefined || b === undefined || typeof kind !== "string" || kind !== b.kind) return undefined;

  if (ARITHMETIC.has(op)) {
    const js = arithmetic(op, a.js, b.js, kind, safe);
    return js === undefined ? undefined : hold(writer, js, kind);
  }

  const compared = COMPARISONS.get(op);
  return compared === undefined ? undefined : hold(writer, `${a.js} ${compared} ${b.js}`, ValueKind.Boolean);
}
