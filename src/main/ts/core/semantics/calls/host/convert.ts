// The conversion of values between the interpreter and the JS of a host function, which holds them as compiled code does. What an
// extern fn declares is trusted, so nothing here is checked.
import { isArrayKind, isScalarKind, isStructKind, ValueKind, type Kind, type StructKind } from "../../types/base/kinds.ts";
import { booleanValue } from "../../types/base/operate.ts";
import { kindOfType } from "../../types/type-test.ts";
import { isTyped, type Value } from "../../types/base/values.ts";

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

/** The Tuff value of a JS result of the given kind. */
export function fromJs(kind: Kind, js: unknown): Value {
  if (kind === ValueKind.Void) return { kind: ValueKind.Void, value: 0n };
  if (kind === ValueKind.Boolean) return booleanValue(js === true);
  if (isScalarKind(kind)) return { kind, value: typeof js === "bigint" ? js : BigInt(Number(js)) };
  if (isArrayKind(kind)) return { kind, elements: Array.isArray(js) ? js.map((element: unknown) => fromJs(kind.element, element)) : [] };
  if (isStructKind(kind) && kind.struct.opaque === true) return handleValue(kind, js);
  if (isStructKind(kind)) return { kind, elements: kind.struct.fields.map((field) => fromJs(kindOfType(field.type), Reflect.get(Object(js), field.name))) };

  // The parser lets no other type cross.
  return { kind: ValueKind.Void, value: 0n };
}
