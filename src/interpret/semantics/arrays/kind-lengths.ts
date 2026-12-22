import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../../diagnostics/diagnostic.ts";
import { aKind, isArrayKind, isScalarKind, isSizedKind, isStructKind, sameKind, kindName, ValueKind, type Kind } from "../types/operate.ts";

export function typeMismatch(source: string, cause: string, fix: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    cause,
    fix,
  );
}

/** Whether two kinds have the same lengths at every position where both are arrays. */
export function sameLengths(a: Kind, b: Kind): boolean {
  if (!isArrayKind(a) || !isArrayKind(b)) return !isArrayKind(a) && !isArrayKind(b);

  return a.length === b.length && sameLengths(a.element, b.element);
}

/** The same kind with no lengths, for a value whose lengths differ between its positions or branches. */
export function withoutLengths(kind: Kind): Kind {
  return isArrayKind(kind) ? { element: withoutLengths(kind.element) } : kind;
}

/** The kind of a value that is one of two branches. Its lengths are kept only when both branches have the same lengths. */
export function joinKinds(thenKind: Kind | undefined, elseKind: Kind | undefined): Kind | undefined {
  const kind = thenKind ?? elseKind;
  if (kind === undefined) return undefined;
  if (thenKind !== undefined && elseKind !== undefined && sameLengths(thenKind, elseKind)) return kind;

  return withoutLengths(kind);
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
  if (!isArrayKind(target) || !isArrayKind(value)) return undefined;

  if (target.length !== undefined && value.length !== undefined && target.length !== value.length) {
    return typeMismatch(
      source,
      `${label} has ${target.length} elements, but the new value has ${value.length}`,
      `assign an array of ${target.length} elements, or declare a new name with let.`,
    );
  }

  return lengthMismatch(source, `an element of ${label}`, target.element, value.element);
}

/** The fix for assigning a value of another type to a name. A plain number given to a sized name needs its suffix. */
export function assignFix(name: string, target: Kind, value: Kind): string {
  if (!isScalarKind(target) || !isSizedKind(target) || value !== ValueKind.Number) {
    return `assign a value of type ${kindName(target)}, or declare a new name with let.`;
  }

  return `write the number with its suffix, such as ${name} = 2${target.toUpperCase()}.`;
}

/**
 * Whether a value of the value kind can be stored under the declared kind: the same type, or a
 * plain number for a sized type, with the same length wherever both lengths are known.
 */
export function compatibleKinds(declared: Kind, value: Kind): boolean {
  if (isScalarKind(declared)) {
    return isScalarKind(value) && (declared === value || (value === ValueKind.Number && isSizedKind(declared)));
  }
  if (isStructKind(declared)) return sameKind(declared, value);
  if (!isArrayKind(value)) return false;

  return (value.length === undefined || value.length === declared.length) && compatibleKinds(declared.element, value.element);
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
      `give the value ${declared.length} elements, or change the annotation's length to ${value.length}.`,
    );
  }

  return typeMismatch(
    source,
    `the value is ${aKind(value)}, but the annotation says ${aKind(declared)}`,
    `write a value of type ${kindName(declared)}, or change the annotation.`,
  );
}
