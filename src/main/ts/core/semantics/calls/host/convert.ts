// The conversion of values between the interpreter and the JS of a host function, which holds them as compiled code does. What an
// extern fn declares is trusted, so nothing here is checked.
import { isArrayKind, isFnKind, isScalarKind, isStructKind, ValueKind, type FnKind, type Kind, type StructKind } from "../../types/base/kinds.ts";
import { booleanValue } from "../../types/base/operate.ts";
import { kindOfType } from "../../types/type-test.ts";
import { isFnValue, isTyped, type FnValue, type Value } from "../../types/base/values.ts";
import { ok } from "../../../diagnostics/result.ts";
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import type { Unwind } from "../../state/boundary.ts";

/** The kinds that a host holds as bigint. */
const BIG: ReadonlySet<ValueKind> = new Set([ValueKind.U64, ValueKind.I64, ValueKind.USize, ValueKind.ISize]);

/**
 * The JS values that the host has given for extern types. Only the declared type says that a value is one, so a replay reads
 * this to compare it by which one it is, whatever its shape.
 */
export const handles = new WeakSet<object>();

/** The value of an extern type that holds the JS value, which is registered as a handle. */
function handleValue(kind: StructKind, js: unknown): Value {
  if ((typeof js === "object" && js !== null) || typeof js === "function") handles.add(js);

  return { kind, elements: [], host: js };
}

/** The JS value of a Tuff value: a number, a bigint, a boolean, an array, or an object of its fields by name. */
export function toJs(value: Value): unknown {
  if (isTyped(value)) {
    if (value.kind === ValueKind.Boolean) return value.value !== 0n;

    return BIG.has(value.kind) ? value.value : Number(value.value);
  }
  if (!("elements" in value)) return undefined;

  if ("host" in value) return value.host;

  const parts = value.elements.map(toJs);
  if (!isStructKind(value.kind)) return parts;

  return Object.fromEntries(value.kind.struct.fields.map((field, index) => [field.name, parts[index]]));
}

/**
 * An error of a Tuff function that a host called, which goes out through the host to the extern call that the host was in. It
 * is also the diagnostic itself, for a host that calls the function after the run has ended.
 */
export interface CallbackFailure extends InterpretTuffError {
  readonly callback: InterpretTuffError;
}

export function isCallbackFailure(thrown: unknown): thrown is CallbackFailure {
  return typeof thrown === "object" && thrown !== null && "callback" in thrown;
}

/** What converting a function needs: the source that its errors name, and the way out through a host. */
export interface Crossing {
  readonly source: string;
  readonly unwind: Unwind;
}

/** The JS value that a host is given for a value of the declared kind. */
export function toHost(crossing: Crossing, kind: Kind | undefined, value: Value): unknown {
  if (kind === ValueKind.Void) return undefined;
  if (kind !== undefined && typeof kind !== "string" && isFnKind(kind) && isFnValue(value)) return callback(crossing, kind, value);

  return toJs(value);
}

/** The JS function that a host is given for a Tuff function, which the host may call at any time. */
function callback(crossing: Crossing, kind: FnKind, fn: FnValue): (...args: unknown[]) => unknown {
  return (...args) => {
    const result = fn.call(crossing.source, kind.params.flatMap((param, index) => (param === undefined ? [] : [fromJs(crossing, param, args[index])])));
    return result.match(
      (value) => toHost(crossing, kind.result, value),
      (error) => {
        const failure: CallbackFailure = { ...error, callback: error };
        return crossing.unwind(failure);
      },
    );
  };
}

/** The Tuff function that calls a function that a host gave. */
function hostFn(crossing: Crossing, kind: FnKind, js: unknown): FnValue {
  return {
    kind,
    call: (_, args) => {
      const given = args.map((arg, index) => toHost(crossing, kind.params[index], arg));
      return ok(fromJs(crossing, kind.result ?? ValueKind.Void, typeof js === "function" ? Reflect.apply(js, undefined, given) : undefined));
    },
  };
}

export function fromJs(crossing: Crossing, kind: Kind, js: unknown): Value {
  if (typeof kind !== "string" && isFnKind(kind)) return hostFn(crossing, kind, js);
  if (kind === ValueKind.Void) return { kind: ValueKind.Void, value: 0n };
  if (kind === ValueKind.Boolean) return booleanValue(js === true);
  if (isScalarKind(kind)) return { kind, value: typeof js === "bigint" ? js : BigInt(Number(js)) };
  if (isArrayKind(kind)) return { kind, elements: Array.isArray(js) ? js.map((element: unknown) => fromJs(crossing, kind.element, element)) : [] };
  if (isStructKind(kind) && kind.struct.opaque === true) return handleValue(kind, js);
  if (isStructKind(kind)) return { kind, elements: kind.struct.fields.map((field) => fromJs(crossing, kindOfType(field.type), Reflect.get(Object(js), field.name))) };

  // The parser lets no other type cross.
  return { kind: ValueKind.Void, value: 0n };
}
