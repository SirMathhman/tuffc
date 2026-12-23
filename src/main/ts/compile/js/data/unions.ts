// Writes unions: a value of one is { t, v }, the tag of its member and the member's value. Also writes the is test.
import { acceptsKind, isArrayKind, isFnKind, isRefKind, isSizedKind, isStructKind, isUnionKind, literalKind, RANGES, sameKind, ValueKind, type Kind, type UnionKind } from "../../../core/semantics/types/kinds.ts";
import { kindOfType } from "../../../core/semantics/types/type-test.ts";
import { TypeKind, type Expr, type Refinement, type SizedType, type TypeExpr } from "../../../core/syntax/ast.ts";
import { sameStruct } from "../../../core/syntax/types/same-type.ts";
import { typeIn } from "../base/bound.ts";
import { isViewKind, sameForm } from "../base/kinds.ts";
import { tagOf } from "../base/tags.ts";
import { hold, type Emitted, type Writer } from "../base/writer.ts";

/** A value as a member of the union. A plain number takes the one sized member that holds it, which the run finds. */
export function wrap(writer: Writer, value: Emitted, wanted: UnionKind): Emitted | undefined {
  const { kind } = value;
  if (typeof kind !== "string" && isUnionKind(kind)) {
    const held = kind.members.every((member) => wanted.members.some((other) => sameForm(member, other)));
    return held ? { js: value.js, kind: wanted } : undefined;
  }

  const member = wanted.members.find((candidate) => sameForm(kind, candidate));
  if (member !== undefined) {
    const tag = tagOf(writer, member);
    return tag === undefined ? undefined : hold(writer, `{ t: ${tag}, v: ${value.js} }`, wanted);
  }
  if (kind !== ValueKind.Number) return undefined;

  const sized = wanted.members.flatMap((candidate) => (typeof candidate === "string" && isSizedKind(candidate) ? [`[${tagOf(writer, candidate)}, "${candidate}"]`] : []));
  return hold(writer, `$.member(${value.js}, [${sized.join(", ")}])`, wanted);
}

/** A union read where the check narrowed it to one member is that member's value. */
export function narrowed(writer: Writer, expr: Expr, value: Emitted): Emitted {
  const seen = writer.types.get(expr);
  if (typeof value.kind === "string" || !isUnionKind(value.kind) || seen === undefined || (typeof seen !== "string" && isUnionKind(seen))) return value;

  return { js: `${value.js}.v`, kind: seen };
}

/** The member of a union that a type names, or undefined when no member is that type. */
export function memberOf(union: UnionKind, type: TypeExpr): Kind | undefined {
  const target = kindOfType(type);
  return union.members.find((member) => (typeof member !== "string" && isStructKind(member) ? typeof target !== "string" && isStructKind(target) && sameStruct(member.struct, target.struct) : member === target));
}

export function refined(js: string, refinement: Refinement, kind: ValueKind): string {
  const big = kind === ValueKind.I64 || kind === ValueKind.U64 || kind === ValueKind.USize || kind === ValueKind.ISize;
  const relation = refinement.relation === "==" ? "===" : refinement.relation === "!=" ? "!==" : refinement.relation;
  return `${js} ${relation} ${refinement.value}${big ? "n" : ""}`;
}

/** The test of a number or boolean against a sized type, which a plain number passes when the type's range holds it. */
function sizedTest(js: string, kind: Kind, type: SizedType): string {
  const target = literalKind(type.suffix);
  const range = RANGES.get(target);
  if (kind !== target && (kind !== ValueKind.Number || range === undefined)) return "false";

  const tests = kind === target ? [] : [`${js} >= ${range?.[0]}`, `${js} <= ${range?.[1]}`];
  if (type.refinement !== undefined) tests.push(refined(js, type.refinement, kind === ValueKind.Number ? ValueKind.Number : target));

  return tests.length === 0 ? "true" : tests.join(" && ");
}

function arrayTest(writer: Writer, value: Emitted, type: TypeExpr): string | undefined {
  const { kind } = value;
  if (type.kind !== TypeKind.Array || typeof kind === "string" || !isArrayKind(kind) || (type.text === true) !== (kind.text === true)) return "false";

  const view = kind.slice === true;
  const length = type.slice === true ? undefined : Number(type.length);
  if (length !== undefined && !view && kind.length !== undefined && kind.length !== length) return "false";

  const element = isTest(writer, { js: "e", kind: kind.element }, type.element);
  if (element === undefined) return undefined;

  const count = `${value.js}.${view ? "n" : "length"}`;
  const tests = length === undefined || (!view && kind.length !== undefined) ? [] : [`${count} === ${length}`];
  const elements = view ? `${value.js}.o.slice(${value.js}.s, ${value.js}.s + ${value.js}.n)` : value.js;
  if (element !== "true") tests.push(element === "false" ? `${count} === 0` : `${elements}.every((e) => ${element})`);

  return tests.length === 0 ? "true" : tests.join(" && ");
}

/**
 * Whether a value is of a fn type. A fn value of the interpreter has a result only where one was declared, which the kind here
 * does not tell, so a test that the result decides is not written.
 */
function fnTest(kind: Kind, wanted: Kind): string | undefined {
  const test = acceptsKind(wanted, kind);
  const bare = typeof kind !== "string" && isFnKind(kind) ? acceptsKind(wanted, { ...kind, result: undefined }) : test;
  return test === bare ? `${test}` : undefined;
}

/** The test of value is type, as matchesType of the interpreter: "true", "false", or JavaScript. Undefined when not written. */
export function isTest(writer: Writer, value: Emitted, written: TypeExpr): string | undefined {
  const type = typeIn(writer, written);
  const { kind } = value;
  if (typeof kind !== "string" && isUnionKind(kind)) {
    if (type.kind === TypeKind.Union) {
      const tags = type.members.flatMap((member) => memberOf(kind, member) ?? []).map((member) => tagOf(writer, member));
      return tags.includes(undefined) ? undefined : `[${tags.join(", ")}].includes(${value.js}.t)`;
    }

    const member = memberOf(kind, type);
    if (member === undefined) return "false";

    const tag = tagOf(writer, member);
    if (tag === undefined) return undefined;

    const test = `${value.js}.t === ${tag}`;
    return type.kind === TypeKind.Sized && type.refinement !== undefined && typeof member === "string" ? `${test} && ${refined(`${value.js}.v`, type.refinement, member)}` : test;
  }
  if (type.kind === TypeKind.Union) {
    const tests = type.members.map((member) => isTest(writer, value, member));
    if (tests.some((test) => test !== "true" && test !== "false")) return undefined;

    return `${tests.filter((test) => test === "true").length === 1}`;
  }
  if (type.kind === TypeKind.Sized) return sizedTest(value.js, kind, type);
  if (type.kind === TypeKind.Array) return arrayTest(writer, value, type);
  if (type.kind === TypeKind.Ref) {
    if (typeof kind === "string" || !isRefKind(kind) || kind.referent === undefined || (type.writable && !kind.writable)) return "false";
    if (typeof kind.referent !== "string" && isArrayKind(kind.referent)) return arrayTest(writer, { js: isViewKind(kind.referent) ? value.js : `${value.js}.o[${value.js}.k]`, kind: kind.referent }, type.referent);
    if (sameKind(kindOfType(type.referent), kind.referent)) return "true";

    // A plain number behind the reference is tested by its value, which is not written.
    return kind.referent === ValueKind.Number ? undefined : "false";
  }
  if (type.kind === TypeKind.Struct) {
    const target = kindOfType(type);
    return `${typeof kind !== "string" && isStructKind(kind) && typeof target !== "string" && isStructKind(target) && sameStruct(kind.struct, target.struct)}`;
  }
  if (type.kind === TypeKind.Fn) return fnTest(kind, kindOfType(type));

  return `${kind === kindOfType(type)}`;
}
