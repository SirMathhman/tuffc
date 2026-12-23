import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { aKind, isArrayKind, isRefKind, isScalarKind, isSizedKind, isStructKind, joinKind, structUnion, compatibleKinds, kindName, suffixOf, ValueKind, type Kind, arrayLike } from "../types/base/kinds.ts";

/**
 * Whether a value has an array whose length the checker cannot see, where the declared kind fixes a length. The lenient rule
 * accepts such a value, so the checker refuses it here. A slice leaves its length out by design, and is not refused.
 */
export function unseenLength(declared: Kind, value: Kind): boolean {
  if (isRefKind(declared) && isRefKind(value)) return declared.referent !== undefined && value.referent !== undefined && unseenLength(declared.referent, value.referent);
  if (!isArrayKind(declared) || !isArrayKind(value) || declared.slice === true || value.slice === true) return false;

  const fixed = declared.length !== undefined || declared.lengthParam !== undefined;
  if (fixed && value.length === undefined && value.lengthParam === undefined) return true;

  return unseenLength(declared.element, value.element);
}

/** The error for a value whose array length is not known before the run, given where a fixed length is declared. */
export function unseenLengthError(source: string, what: string, declared: Kind): InterpretTuffError {
  return typeMismatch(
    source,
    `${what} has an array whose length is not known before the run, but the type says ${aKind(declared)}`,
    "an array whose length the checker cannot see may have any number of elements, so it cannot take the place of one with a fixed length.",
    "give it a length the checker can see, such as an array literal, or change the type to match.",
  );
}

export function typeMismatch(source: string, cause: string, why: string, fix: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    cause,
    why,
    fix,
  );
}

/** Whether two kinds have the same lengths at every position where both are arrays, behind references too. */
export function sameLengths(a: Kind, b: Kind): boolean {
  if (isRefKind(a) && isRefKind(b)) {
    return a.referent === undefined || b.referent === undefined || sameLengths(a.referent, b.referent);
  }
  if (!isArrayKind(a) || !isArrayKind(b)) return !isArrayKind(a) && !isArrayKind(b);

  return a.length === b.length && sameLengths(a.element, b.element);
}

/** The same kind with no lengths, for a value whose lengths differ between its positions or branches. */
export function withoutLengths(kind: Kind): Kind {
  if (isRefKind(kind)) {
    return { referent: kind.referent === undefined ? undefined : withoutLengths(kind.referent), writable: kind.writable };
  }

  return isArrayKind(kind) ? arrayLike(kind, withoutLengths(kind.element)) : kind;
}

/**
 * The kind of a value that is one of two branches, which the caller has checked can be joined.
 * Its lengths are kept only when both branches have the same lengths.
 */
export function joinKinds(thenKind: Kind | undefined, elseKind: Kind | undefined): Kind | undefined {
  const known = thenKind ?? elseKind;
  if (known === undefined) return undefined;
  if (thenKind === undefined || elseKind === undefined) return withoutLengths(known);

  const joined = joinKind(thenKind, elseKind) ?? structUnion(thenKind, elseKind) ?? known;
  return sameLengths(thenKind, elseKind) ? joined : withoutLengths(joined);
}

/**
 * The error for assigning an array whose length differs from the target's. Every position
 * where both kinds have a known length is compared, so a nested array keeps its length too.
 */
export function lengthMismatch(
  source: string,
  label: string,
  target: Kind | undefined,
  value: Kind | undefined,
): InterpretTuffError | undefined {
  if (target === undefined || value === undefined) return undefined;
  if (isRefKind(target) && isRefKind(value)) return lengthMismatch(source, `the array behind ${label}`, target.referent, value.referent);
  if (!isArrayKind(target) || !isArrayKind(value)) return undefined;

  if (target.length !== undefined && value.length !== undefined && target.length !== value.length) {
    return typeMismatch(
      source,
      `${label} has ${target.length} elements, but the new value has ${value.length}`,
      "an array's length is part of its type, so an array of another length cannot be stored there.",
      `assign an array of ${target.length} elements, or declare a new name with let.`,
    );
  }

  return lengthMismatch(source, `an element of ${label}`, target.element, value.element);
}

/**
 * The mismatch of the length of an array given where another length is taken, such as 3 elements given to a parameter that takes 2.
 * role names what takes it, such as the parameter or the return type. Undefined when the lengths agree, or when one is not known.
 */
export function argumentLengthMismatch(source: string, label: string, wanted: Kind, given: Kind, role = "the parameter"): InterpretTuffError | undefined {
  const takes = isRefKind(wanted) ? wanted.referent : wanted;
  const have = isRefKind(given) ? given.referent : given;
  if (takes === undefined || have === undefined || !isArrayKind(takes) || !isArrayKind(have)) return undefined;

  const length = takes.lengthParam ?? takes.length;
  const got = have.lengthParam ?? have.length;
  if (length === undefined || got === undefined || length === got) return undefined;

  const taken = lengthText(length);
  return typeMismatch(
    source,
    `${label} has ${lengthText(got)}, but ${role} takes ${taken}`,
    "an array's length is part of its type, so an array of another length cannot go to this place.",
    `give ${label} ${taken}, or change ${role === "the parameter" ? "the parameter's" : `${role}'s`} length.`,
  );
}

/** A length as a message says it: a number of elements, or the name of a length parameter. */
function lengthText(length: number | string): string {
  return typeof length === "number" ? `${length} elements` : `the length ${length}`;
}

/** The fix for assigning a value of another type to a name. A plain number given to a sized name needs its suffix. */
export function assignFix(name: string, target: Kind, value: Kind): string {
  if (!isScalarKind(target) || !isSizedKind(target) || value !== ValueKind.Number) {
    return `assign a value of type ${kindName(target)}, or declare a new name with let.`;
  }

  return `write the number with its suffix, such as ${name} = 2${suffixOf(target)}.`;
}

/** The kind that field and index steps apply to: references are passed through. undefined when not known before running. */
export function referentOf(kind: Kind | undefined): Kind | undefined {
  return kind !== undefined && isRefKind(kind) ? referentOf(kind.referent) : kind;
}

/** The error for an annotated let whose value has another type, when both kinds are known before running. */
export function annotationMismatch(source: string, declared: Kind, value: Kind | undefined): InterpretTuffError | undefined {
  if (value === undefined || compatibleKinds(declared, value)) return undefined;

  if (
    isArrayKind(declared) &&
    isArrayKind(value) &&
    value.length !== undefined &&
    value.length !== declared.length &&
    compatibleKinds(declared.element, value.element)
  ) {
    return typeMismatch(
      source,
      `the value has ${value.length} elements, but the annotation says ${declared.length}`,
      "the annotation fixes the array length, and the value has another length.",
      `give the value ${declared.length} elements, or change the annotation's length to ${value.length}.`,
    );
  }

  return typeMismatch(
    source,
    `the value is ${aKind(value)}, but the annotation says ${aKind(declared)}`,
    "the annotation fixes the type, and the value has a different one.",
    `write a value of type ${kindName(declared)}, or change the annotation.`,
  );
}
